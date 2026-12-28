import { describe, expect, it } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { ChatOptions, LLMResponse } from "../../src/llm/LLMAdapter.js";
import type { AgentAction, AgentConfig, AgentMessage } from "../../src/types/AgentTypes.js";
import type { AgentTool } from "../../src/types/PluginTypes.js";
import type { TokenBudget } from "../../src/types/ScheduleTypes.js";
import { InMemoryMemoryStore } from "../helpers/InMemoryMemoryStore.js";

interface Call {
  tick: number;
  prompt: string;
  options: ChatOptions | undefined;
}

/** A world with one agent whose model uses the same tokens at each call. */
async function run(options: {
  budget: TokenBudget;
  ticks: number;
  usage?: LLMResponse["usage"];
  agent?: Partial<AgentConfig>;
  answer?: (call: number) => Partial<LLMResponse>;
  onTick?: (tick: number, engine: WorldEngine) => void;
  memories?: number;
}) {
  const calls: Call[] = [];
  const memoryStore = new InMemoryMemoryStore();
  for (let i = 0; i < (options.memories ?? 0); i++) {
    await memoryStore.save({
      id: `m${i}`, agentId: "ada", tick: 0, type: "action", content: `memory-${i}`, timestamp: new Date(i),
    });
  }
  const engine = new WorldEngine({
    worldId: "w",
    maxTicks: options.ticks,
    memoryStore,
    llm: { baseURL: "http://unused", apiKey: "test", model: "m", maxTokens: 100 },
    adapterFactory: () => {
      const answer = async (messages: AgentMessage[], chat: ChatOptions | undefined): Promise<LLMResponse> => {
        calls.push({ tick: engine.getContext().tickCount, prompt: messages.map((m) => m.content).join("\n"), options: chat });
        return {
          content: '{"actionType":"observe","content":"ok","stateUpdate":{"energy":80}}',
          usage: options.usage,
          ...options.answer?.(calls.length),
        };
      };
      return { chat: answer, chatWithTools: (messages, _tools, chat) => answer(messages, chat) };
    },
  });
  engine.addAgent({
    id: "ada", role: "person", name: "Ada", iterationsPerTick: 1, alwaysThink: true,
    tokenBudget: options.budget, ...options.agent,
  });
  const statuses: string[] = [];
  const actions: AgentAction[] = [];
  engine.on("tick", (tick) => options.onTick?.(tick, engine));
  engine.use({
    name: "status", version: "1.0.0",
    async onAgentAction(action) {
      actions.push(action);
      return action;
    },
    async onAgentStatusChange(event) { statuses.push(`${event.tick}:${event.type}:${event.requestedBy}`); },
  });
  await engine.start();
  return {
    engine, calls, statuses, actions,
    ticks: calls.map((call) => call.tick),
    log: (type: string) => engine.getEventLog().filter((e) => e.type === type),
  };
}

describe("token budgets", () => {
  it("degrades: near the limit the agent still acts, with fewer memories", async () => {
    const { calls } = await run({
      budget: { perHour: 10_000, policy: "degrade", degradeAt: 0.5 },
      usage: { inputTokens: 5_000, outputTokens: 0 }, ticks: 2, memories: 20,
    });
    const memories = calls.map(({ prompt }) => prompt.match(/memory-/g)!.length);
    expect(calls).toHaveLength(2);
    expect(memories[1]).toBeLessThan(memories[0]!);
    expect(memories[1]).toBeGreaterThan(0);
  });

  it("degrades: at the limit it makes no call, and it is not paused", async () => {
    const { ticks, engine } = await run({
      budget: { perHour: 10_000, policy: "degrade" }, usage: { inputTokens: 5_000, outputTokens: 0 }, ticks: 5,
    });
    expect(ticks).toEqual([1, 2]);
    expect(engine.getAgentStatuses()).toEqual({ ada: "running" });
  });

  it("makes no call beyond the limit inside a tool loop, and keeps what the tools did", async () => {
    let executed = 0;
    const tool: AgentTool = {
      name: "dig", description: "dig", inputSchema: { type: "object" },
      async execute() { executed++; return "a well"; },
    };
    const { calls, log, actions } = await run({
      budget: { perTick: 8_000 }, ticks: 1, usage: { inputTokens: 7_990, outputTokens: 0 },
      agent: { tools: [tool] },
      answer: () => ({ toolCalls: [{ id: "1", name: "dig", arguments: {} }] }),
    });
    expect(calls).toHaveLength(1);
    expect(executed).toBe(1);
    expect(log("agent:error")).toEqual([]);
    expect(JSON.stringify(actions)).toContain("a well");
  });

  it("refuses a prompt that does not fit, and says so", async () => {
    const { calls, log, engine } = await run({ budget: { perTick: 20 }, ticks: 2 });
    expect(calls).toEqual([]);
    expect(log("budget:exhausted")).toHaveLength(2);
    expect(engine.getAgentStatuses()).toEqual({ ada: "running" });
  });

  it("pauses at the hour limit and resumes when the hour renews", async () => {
    const { ticks, statuses } = await run({
      budget: { perHour: 10_000 }, usage: { inputTokens: 10_000, outputTokens: 0 }, ticks: 62,
    });
    expect(ticks).toEqual([1, 60]);
    expect(statuses).toEqual(["2:agent:pause:token-budget", "60:agent:resume:token-budget", "61:agent:pause:token-budget"]);
  });

  it("leaves paused an agent that a person has paused, before or after the budget did", async () => {
    for (const pauseAt of [1, 30]) {
      const { ticks, engine } = await run({
        budget: { perHour: 10_000 }, usage: { inputTokens: 10_000, outputTokens: 0 }, ticks: 62,
        onTick: (tick, world) => { if (tick === pauseAt) world.pauseAgent("ada"); },
      });
      expect(ticks).toEqual(pauseAt === 1 ? [] : [1]);
      expect(engine.getAgentStatuses()).toEqual({ ada: "paused" });
    }
  });

  it("stops the agent for good with the stop policy", async () => {
    const { ticks, engine } = await run({
      budget: { lifetime: 10_000, policy: "stop" }, usage: { inputTokens: 10_000, outputTokens: 0 }, ticks: 3,
    });
    expect(ticks).toEqual([1]);
    expect(engine.getAgentStatuses().ada ?? "stopped").toBe("stopped");
  });
});
