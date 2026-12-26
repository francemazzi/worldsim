import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPhoneAsset,
  InMemoryAssetStore,
  InMemoryGraphStore,
  PhonePlugin,
  WorldEngine,
} from "../../src/index.js";
import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import { createMessageId, MessageBus } from "../../src/messaging/MessageBus.js";
import type { Message } from "../../src/messaging/Message.js";
import type { AgentConfig, AgentMessage } from "../../src/types/AgentTypes.js";
import type { WorldConfig } from "../../src/types/WorldTypes.js";

const MARKER = "MARKER-PRIVATE";
const OBSERVE: LLMResponse = { content: '{"actionType":"observe","content":"ok"}' };
const useTool = (name: string, args: Record<string, unknown>): LLMResponse => ({
  content: "",
  toolCalls: [{ id: "1", name, arguments: args }],
});

type Turn = (tick: number, messages: AgentMessage[]) => LLMResponse;

/** `a` and `c` are one metre apart, `b` is far from both. */
async function run(options: {
  mode: "legacy" | "perception";
  maxTicks?: number;
  turns?: Record<string, Turn>;
  agents?: Record<string, Partial<AgentConfig>>;
  config?: Partial<WorldConfig>;
  onTick?: (tick: number, bus: MessageBus) => void;
}) {
  const assetStore = new InMemoryAssetStore();
  await assetStore.addAssets([
    createPhoneAsset({ agentId: "a", phoneNumber: "111" }),
    createPhoneAsset({ agentId: "b", phoneNumber: "222" }),
  ]);
  const graphStore = new InMemoryGraphStore();
  const prompts: { agent: string; tick: number; text: string }[] = [];
  const stimuli: unknown[] = [];
  const engine: WorldEngine = new WorldEngine({
    worldId: "private",
    maxTicks: options.maxTicks ?? 4,
    llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
    adapterFactory: ({ model }) => {
      const chat = async (messages: AgentMessage[]) => {
        const tick = engine.getMessageBus().currentTick;
        const afterTool = messages.some((m) => m.role === "tool");
        if (!afterTool) prompts.push({ agent: model, tick, text: messages.map((m) => m.content).join("\n") });
        return afterTool ? OBSERVE : (options.turns?.[model]?.(tick, messages) ?? OBSERVE);
      };
      return { chat, chatWithTools: chat };
    },
    assetStore,
    graphStore,
    defaultBroadcastRadius: 0.05,
    interaction: {
      mode: options.mode,
      defaultSenses: [
        { channel: "sound", radiusKm: 0.05 },
        { channel: "sight", radiusKm: 0.05 },
        { channel: "language" },
      ],
    },
    ...options.config,
  });
  engine.use(
    new PhonePlugin({
      assetStore,
      messageBus: engine.getMessageBus(),
      conversationManager: engine.getConversationManager(),
    }),
  );
  engine.use({
    name: "recorder",
    version: "1.0.0",
    onStimulusEmit: async (stimulus) => {
      stimuli.push(stimulus);
      return stimulus;
    },
  });
  const latitude: Record<string, number> = { a: 45, c: 45.00001, b: 46 };
  for (const id of ["a", "b", "c"]) {
    engine.addAgent({
      id,
      role: "person",
      name: id,
      iterationsPerTick: 2,
      llm: { model: id },
      profile: {
        name: id,
        personality: [],
        goals: ["live"],
        location: { current: { latitude: latitude[id]!, longitude: 9 } },
      },
      ...options.agents?.[id],
    });
  }
  engine.on("tick", (tick) => options.onTick?.(tick, engine.getMessageBus()));
  await engine.start();
  return {
    stimuli: JSON.stringify(stimuli),
    log: engine.getEventLog(),
    prompts,
    seen: (text: string, agent: string) =>
      prompts.filter((p) => p.agent === agent && p.text.includes(text)).map((p) => p.tick),
    relationsOf: (agentId: string) => graphStore.getRelationships({ agentId }),
  };
}

const directTo = (to: string, content: string, tick: number): Message => ({
  id: createMessageId(),
  from: "a",
  to,
  type: "system",
  content,
  tick,
  metadata: { channel: "direct" },
});

describe("private channels", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  for (const mode of ["legacy", "perception"] as const) {
    describe(mode, () => {
      it("delivers an SMS once, on the next tick, and only to the recipient", async () => {
        let sent = false;
        const result = await run({
          mode,
          turns: {
            a: () => {
              if (sent) return OBSERVE;
              sent = true;
              return useTool("send_sms", { toPhoneNumber: "222", body: MARKER });
            },
          },
        });

        expect(result.seen(MARKER, "b")).toEqual([2]);
        expect(result.seen(MARKER, "c")).toEqual([]);
        expect(result.stimuli).not.toContain(MARKER);
        expect(await result.relationsOf("c")).toEqual([]);
      });

      it("delivers the lines of a call to the other participant only, in order", async () => {
        const result = await run({
          mode,
          maxTicks: 6,
          agents: { a: { iterationsPerTick: 1 }, b: { iterationsPerTick: 1 } },
          turns: {
            a: (tick) => (tick === 1 ? useTool("start_call", { toPhoneNumber: "222" }) : OBSERVE),
            b: (_tick, messages) =>
              messages.some((m) => m.content.includes("[chiamata in arrivo da"))
                ? useTool("speak_in_call", { line: MARKER })
                : OBSERVE,
          },
        });

        expect(result.seen("[chiamata in arrivo da", "b")).toEqual([2]);
        expect(result.seen(MARKER, "a")).toEqual([3]);
        expect(result.seen("[chiamata in arrivo da", "c")).toEqual([]);
        expect(result.seen(MARKER, "c")).toEqual([]);
        expect(result.stimuli).not.toContain(MARKER);
      });

      it("shows a direct message published before the agents run in the same tick", async () => {
        const result = await run({
          mode,
          onTick: (tick, bus) => {
            if (tick === 2) bus.publish(directTo("b", MARKER, tick));
          },
        });

        expect(result.seen(MARKER, "b")).toEqual([2]);
        expect(result.seen(MARKER, "c")).toEqual([]);
      });
    });
  }

  it("shows a perceived sentence once in the prompt, not again as a message", async () => {
    const result = await run({
      mode: "perception",
      maxTicks: 2,
      config: { maxConcurrentAgents: 1 },
      agents: { a: { iterationsPerTick: 1 }, c: { iterationsPerTick: 1 } },
      turns: { a: (tick) => (tick === 1 ? { content: '{"actionType":"speak","content":"Nice day"}' } : OBSERVE) },
    });

    const heard = result.prompts.filter((p) => p.agent === "c" && p.text.includes("Nice day"));
    expect(heard.length).toBeGreaterThan(0);
    for (const prompt of heard) expect(prompt.text.split("Nice day")).toHaveLength(2);
  });

  it("waits for a recipient that is asleep, and for one whose turn failed", async () => {
    let failures = 1;
    const result = await run({
      mode: "legacy",
      maxTicks: 6,
      agents: {
        b: { schedule: { sleepCycle: { activeFrom: 4, activeTo: 10, period: 12 } } },
      },
      turns: {
        b: (_tick, messages) => {
          if (messages.some((m) => m.content.includes(MARKER)) && failures-- > 0) throw new Error("model down");
          return OBSERVE;
        },
      },
      onTick: (tick, bus) => {
        if (tick === 1) bus.publish(directTo("b", MARKER, tick));
      },
    });

    // Asleep until tick 4, which fails, so tick 5 shows it again and is the last.
    expect(result.seen(MARKER, "b")).toEqual([4, 5]);
  });

  it("drops an unread message after the configured time, and logs it without its content", async () => {
    const result = await run({
      mode: "legacy",
      maxTicks: 6,
      config: { messageRouting: { privateMessageTtlTicks: 2 } },
      agents: { b: { schedule: { sleepCycle: { activeFrom: 4, activeTo: 10, period: 12 } } } },
      onTick: (tick, bus) => {
        if (tick === 1) bus.publish(directTo("b", MARKER, tick));
      },
    });

    expect(result.seen(MARKER, "b")).toEqual([]);
    const expired = result.log.filter((event) => event.type === "message:expired");
    expect(expired).toMatchObject([{ agentId: "b", tick: 3, payload: { from: "a", type: "system" } }]);
    expect(JSON.stringify(expired)).not.toContain(MARKER);
  });
});
