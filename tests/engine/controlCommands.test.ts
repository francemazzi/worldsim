import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import { createMessageId } from "../../src/messaging/MessageBus.js";
import type { AgentMessage } from "../../src/types/AgentTypes.js";
import type { WorldSimPlugin } from "../../src/types/PluginTypes.js";

type Command = { action: "pause" | "resume" | "stop"; target?: string };

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** `a` and `b` speak every tick. `governor` evaluates them and issues the commands of that tick. */
async function run(options: {
  commands?: Record<number, Command[]>;
  maxTicks?: number;
  plugin?: Partial<WorldSimPlugin>;
  onTick?: (tick: number, engine: WorldEngine) => void;
}) {
  const turns: string[] = [];
  const changes: string[] = [];
  const engine: WorldEngine = new WorldEngine({
    worldId: "commands",
    initiativeInterval: 1,
    maxTicks: options.maxTicks ?? 4,
    llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
    interaction: { mode: "perception", defaultSenses: [{ channel: "sound", radiusKm: 1 }] },
    adapterFactory: ({ model }) => {
      const chat = async (messages: AgentMessage[]): Promise<LLMResponse> => {
        const tick = engine.getMessageBus().currentTick;
        if (model !== "governor") {
          turns.push(`${model}@${tick}`);
          return { content: '{"actionType":"speak","content":"hello"}' };
        }
        const commands = options.commands?.[tick] ?? [];
        if (commands.length > 0 && messages.at(-1)!.role !== "tool") {
          return {
            content: "",
            toolCalls: commands.map(({ action, target = "a" }, i) => ({
              id: String(i), name: "control_agent", arguments: { targetAgentId: target, action, reason: "test" },
            })),
          };
        }
        return { content: "[]" };
      };
      return { chat, chatWithTools: chat };
    },
  });
  engine.intervene({
    id: "rule",
    rulesPatch: { add: [{ id: "r", priority: 1, scope: "all", instruction: "Be kind", enforcement: "hard" }] },
  });
  engine.use({
    name: "recorder", version: "1.0.0",
    onAgentStatusChange: async (event, from, to) => {
      changes.push(`${event.agentId}:${from}>${to}@${engine.getContext().tickCount}`);
    },
    ...options.plugin,
  });
  for (const id of ["a", "b"]) {
    engine.addAgent({
      id, role: "person", name: id, iterationsPerTick: 1, llm: { model: id },
      profile: { name: id, personality: [], goals: ["talk"], location: { current: { latitude: 45, longitude: 9 } } },
    });
  }
  engine.addAgent({ id: "governor", role: "control", name: "governor", llm: { model: "governor" } });
  if (options.onTick) engine.on("tick", (tick) => options.onTick!(tick, engine));
  await engine.start();
  return {
    engine,
    changes,
    turnsOf: (id: string) => turns.filter((t) => t.startsWith(`${id}@`)).map((t) => Number(t.split("@")[1])),
    logged: engine.getEventLog().filter((e) => e.type.startsWith("agent:")).map((e) => `${e.type}@${e.tick}`),
  };
}

describe("requests a control agent makes during the evaluation", () => {
  it("pause and resume from the next tick, once each", async () => {
    const result = await run({ commands: { 1: [{ action: "pause" }], 3: [{ action: "resume" }] } });
    expect(result.turnsOf("a")).toEqual([1, 4]);
    expect(result.turnsOf("b")).toEqual([1, 2, 3, 4]);
    expect(result.changes).toEqual(["a:running>paused@1", "a:paused>running@3"]);
    expect(result.logged).toEqual(["agent:pause@1", "agent:resume@3"]);
  });

  it("stop from the next tick", async () => {
    const result = await run({ commands: { 2: [{ action: "stop" }] } });
    expect(result.turnsOf("a")).toEqual([1, 2]);
    expect(result.logged).toEqual(["agent:stop@2"]);
  });

  it("are logged once when repeated", async () => {
    const pause: Command = { action: "pause" };
    const result = await run({ commands: { 1: [pause, pause], 2: [pause] } });
    expect(result.logged).toEqual(["agent:pause@1"]);
    expect(result.changes).toEqual(["a:running>paused@1"]);
  });

  it("take effect in the last tick too", async () => {
    const result = await run({ maxTicks: 1, commands: { 1: [{ action: "stop" }] } });
    expect(result.engine.getAgent("a")).toBeUndefined();
  });
});

describe("a status hook", () => {
  const steps: string[] = [];
  const plugin: Partial<WorldSimPlugin> = {
    onWorldTick: async (tick) => {
      steps.push(`tick ${tick}`);
    },
    onAgentStatusChange: async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      steps.push("hook done");
    },
  };
  beforeEach(() => {
    steps.length = 0;
  });

  it("ends before the next tick after a control agent's request", async () => {
    await run({ maxTicks: 2, plugin, commands: { 1: [{ action: "pause" }] } });
    expect(steps).toEqual(["tick 1", "hook done", "tick 2"]);
  });

  it("ends before the next tick after a host command, and runs once", async () => {
    const result = await run({
      maxTicks: 2, plugin, onTick: (tick, engine) => {
        if (tick === 1) engine.pauseAgent("a");
      },
    });
    expect(steps).toEqual(["tick 1", "hook done", "tick 2"]);
    expect(result.logged).toEqual(["agent:paused@1"]);
  });
});

describe.each(["control agent", "host"])("an agent stopped by the %s", (by) => {
  it("cannot be perceived with, found or written to", async () => {
    const { engine } = await run({
      commands: by === "host" ? {} : { 1: [{ action: "stop" }] },
      onTick: (tick, world) => {
        if (tick === 1) {
          world.getMessageBus().publish({
            id: createMessageId(), from: "b", to: "a", type: "sms", content: "before", tick,
          });
          world.createConversation("a", ["b"]);
          world.endConversation(world.getConversationManager().getConversationForAgent("a")!.id);
        }
        if (tick === 2) {
          if (by === "host") world.stopAgent("a");
          world.getMessageBus().publish({
            id: createMessageId(), from: "b", to: "a", type: "sms", content: "after", tick,
          });
        }
      },
    });
    expect(engine.getPerceptionEngine().hasPerceiver("a")).toBe(false);
    expect(engine.getLocationIndex().getLocation("a")).toBeUndefined();
    expect(engine.getLocationIndex().findNearby("b", 1)).toEqual([]);
    expect(engine.getMessageBus().getMessages("a", 4)).toEqual([]);
    expect(engine.getAgentStatuses()).not.toHaveProperty("a");
  });

  it("does not keep the others waiting for its turn in a conversation", async () => {
    const { turnsOf } = await run({
      commands: by === "host" ? {} : { 1: [{ action: "stop" }] },
      onTick: (tick, world) => {
        if (tick === 1) world.createConversation("a", ["b"]);
        if (tick === 2 && by === "host") world.stopAgent("a");
      },
    });
    expect(turnsOf("b").at(-1)).toBe(4);
  });
});
