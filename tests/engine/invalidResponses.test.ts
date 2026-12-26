import { afterEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import { InMemoryMemoryStore } from "../../src/index.js";
import type { AgentAction, AgentConfig, AgentMessage } from "../../src/types/AgentTypes.js";
import type { WorldConfig } from "../../src/types/WorldTypes.js";

const TRUNCATED = '{"actionType":"speak","content":"the vault code is MARKER';
const OBSERVE = '{"actionType":"observe","content":"ok"}';

async function run(
  answer: (model: string, messages: AgentMessage[]) => LLMResponse,
  options: { config?: Partial<WorldConfig>; agent?: Partial<AgentConfig> } = {},
) {
  const memoryStore = new InMemoryMemoryStore();
  const actions: AgentAction[] = [];
  const prompts: string[] = [];
  const routed: unknown[] = [];
  let calls = 0;
  const engine = new WorldEngine({
    worldId: "invalid",
    maxTicks: 1,
    maxConcurrentAgents: 1,
    memoryStore,
    llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
    adapterFactory: ({ model }) => {
      const chat = async (messages: AgentMessage[]) => {
        calls++;
        prompts.push(`${model}: ${messages.map((m) => m.content).join("\n")}`);
        return answer(model, messages);
      };
      return { chat, chatWithTools: chat };
    },
    ...options.config,
  });
  engine.use({
    name: "recorder",
    version: "1.0.0",
    onAgentAction: async (action) => {
      actions.push(action);
      return action;
    },
    onMessageRouted: async (receipt) => {
      routed.push(receipt);
    },
  });
  for (const id of ["a", "b"]) {
    engine.addAgent({
      id,
      role: "person",
      name: id,
      llm: { model: id },
      profile: {
        name: id,
        personality: [],
        goals: ["live"],
        location: { current: { latitude: 45, longitude: 9 } },
      },
      ...(id === "a" ? options.agent : {}),
    });
  }
  await engine.start();
  const log = engine.getEventLog();
  return {
    actions,
    routed,
    calls,
    prompts,
    memories: await memoryStore.getRecent("a", 10),
    of: (type: string) => log.filter((event) => event.type === type),
  };
}

describe("invalid model responses", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(["legacy", "perception"] as const)("never reach other agents in %s mode", async (mode) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await run((model) => ({ content: model === "a" ? TRUNCATED : OBSERVE }), {
      config: {
        interaction: { mode, defaultSenses: [{ channel: "sound", radiusKm: 1 }] },
      },
    });

    expect(result.of("action:invalid")).toMatchObject([
      { agentId: "a", payload: { reason: "truncated JSON object", response: TRUNCATED, repairAttempts: 0 } },
    ]);
    expect(result.of("agent:error")).toEqual([]);
    expect(result.actions.map((action) => action.agentId)).toEqual(["b"]);
    expect(JSON.stringify(result.routed)).not.toContain('"from":"a"');
    expect(result.prompts.filter((p) => p.startsWith("b:")).join()).not.toContain("MARKER");
    expect(result.memories).toEqual([]);
    expect(result.calls).toBe(2);
  });

  it("asks again when repair attempts are allowed, and counts them", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let failures = 2;
    const result = await run(
      (model) => ({
        content: model === "a" ? (failures-- > 0 ? "no json" : '{"actionType":"speak","content":"hi"}') : OBSERVE,
      }),
      { config: { responseRepairAttempts: 3 } },
    );

    expect(result.of("action:repaired")).toMatchObject([{ agentId: "a", payload: { repairAttempts: 2 } }]);
    expect(result.of("action:invalid")).toEqual([]);
    expect(result.actions).toContainEqual(expect.objectContaining({ agentId: "a", payload: "hi" }));
    expect(result.calls).toBe(4);
  });

  it("does not run a tool with unusable arguments, and lets the turn continue", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const execute = vi.fn();
    const result = await run(
      (model, messages) =>
        model === "a" && !messages.some((m) => m.role === "tool")
          ? {
              content: "",
              toolCalls: [{ id: "1", name: "pay", arguments: {}, argumentsError: "tool arguments are not valid JSON" }],
            }
          : { content: OBSERVE },
      { agent: { tools: [{ name: "pay", description: "Pays", inputSchema: {}, execute }] } },
    );

    expect(execute).not.toHaveBeenCalled();
    expect(result.of("agent:error")).toEqual([]);
    expect(result.of("action:invalid")).toMatchObject([
      { payload: { reason: 'Tool "pay": tool arguments are not valid JSON' } },
    ]);
  });
});
