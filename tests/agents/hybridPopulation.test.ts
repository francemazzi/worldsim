import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { WorldEngine, worldRandom } from "../../src/index.js";
import type { AgentConfig, AgentPolicy, AgentTool, LLMAdapter, LLMConfig, TurnView, WorldConfig } from "../../src/index.js";
import { InMemoryGraphStore } from "../helpers/InMemoryGraphStore.js";
import { InMemoryMemoryStore } from "../helpers/InMemoryMemoryStore.js";
import { entriesOf, happened, useDirectory } from "../replay/helpers.js";

const directory = useDirectory();
const SQUARE = { latitude: 45, longitude: 9 };
const FAR_AWAY = { latitude: 45.5, longitude: 9 };

interface Call { model: string; agent: string; prompt: string }

/** People in a square, and what each model was asked. */
function createSquare(agents: Array<Partial<AgentConfig> & { id: string; at?: typeof SQUARE }>, config: Partial<WorldConfig> = {}, delay = (_agent: string) => 0) {
  const calls: Call[] = [];
  const adapterFactory = ({ model }: LLMConfig): LLMAdapter => {
    const chat: LLMAdapter["chat"] = async (messages) => {
      const prompt = messages.map(({ content }) => content).join("\n");
      const agent = /I am (\w+)/.exec(prompt)?.[1] ?? "?";
      calls.push({ model, agent, prompt });
      await new Promise((resolve) => setTimeout(resolve, delay(agent)));
      return { content: `{"actionType":"speak","content":"${model} speaks"}`, usage: { inputTokens: 100, outputTokens: 10 } };
    };
    return { chat, chatWithTools: (messages, _tools, options) => chat(messages, options) };
  };
  const graphStore = new InMemoryGraphStore();
  const engine = new WorldEngine({
    worldId: "square",
    maxTicks: 4,
    tickIntervalMs: 0,
    llm: { baseURL: "http://unused.test", apiKey: "unused", model: "strong" },
    lightLlm: { baseURL: "http://unused.test", apiKey: "unused", model: "small" },
    adapterFactory,
    memoryStore: new InMemoryMemoryStore(),
    graphStore,
    interaction: { mode: "perception", defaultSenses: [{ channel: "sound", radiusKm: 0.05 }, { channel: "language" }] },
    ...config,
  });
  for (const { at = SQUARE, ...agent } of agents) {
    engine.addAgent({
      role: "person", name: agent.id, systemPrompt: `I am ${agent.id}`,
      profile: { name: agent.id, personality: [], goals: [], location: { current: at } }, ...agent,
    });
  }
  const events = (type: string) => engine.getEventLog().filter((event) => event.type === type)
    .map(({ tick, agentId, payload }) => ({ tick, agentId, ...(payload as object) }));
  return { engine, calls, graphStore, events };
}

/** Keeps every view, and shouts at each tick. */
function crier(views: TurnView[] = []): AgentPolicy {
  return (view) => {
    views.push(view);
    return { actionType: "speak", content: `news ${view.tick}` };
  };
}

describe("agents that follow rules", () => {
  it("live with people who use a model, and never ask one", async () => {
    const views: TurnView[] = [];
    const { engine, calls } = createSquare([
      { id: "crier", policy: crier(views) },
      { id: "main", alwaysThink: true },
      { id: "secondary", alwaysThink: true, llmTier: "light" },
      { id: "hermit", at: FAR_AWAY, alwaysThink: true },
    ]);
    await engine.start();

    expect(new Set(calls.map(({ agent, model }) => `${agent}: ${model}`))).toEqual(new Set(["main: strong", "secondary: small", "hermit: strong"]));
    expect(engine.getTokenUsage("crier")).toBeUndefined();
    // It decides at every tick, also when nothing is new.
    expect(views.map(({ tick }) => tick)).toEqual([1, 2, 3, 4]);
    // Speech goes both ways, and only as far as it carries.
    expect(calls.some(({ agent, prompt }) => agent === "main" && prompt.includes("news 1"))).toBe(true);
    expect(calls.some(({ agent, prompt }) => agent === "hermit" && prompt.includes("news"))).toBe(false);
    const heard = views.flatMap(({ percepts }) => percepts.map(({ stimulus }) => stimulus.source.id));
    expect(new Set(heard)).toEqual(new Set(["main", "secondary"]));
    expect(new Set(views.at(-1)!.relationships.filter(({ from }) => from === "crier").map(({ to }) => to))).toEqual(new Set(["main", "secondary"]));
  });

  it("do not understand a language they do not speak", async () => {
    const views: TurnView[] = [];
    const senses = (languages: string[]): AgentConfig["senses"] => [{ channel: "sound", radiusKm: 0.05 }, { channel: "language", languages }];
    const { engine } = createSquare([
      { id: "crier", senses: senses(["fr"]), policy: () => ({ actionType: "speak", content: "bonjour", metadata: { language: "fr" } }) },
      { id: "listener", senses: senses(["it"]), policy: (view) => void views.push(view) },
    ]);
    await engine.start();
    const heard = views.flatMap(({ percepts }) => percepts.map(({ stimulus }) => stimulus));
    expect(heard.length).toBeGreaterThan(0);
    expect(heard.every(({ payload }) => payload === "")).toBe(true);
  });

  it("obey the same governance, and learn what was rejected", async () => {
    const views: TurnView[] = [];
    const { engine, calls, events } = createSquare([
      { id: "crier", policy: crier(views) },
      { id: "main", alwaysThink: true },
    ], {
      governance: { mode: "enforce", checks: [({ actorId }) => (actorId === "crier" ? { verdict: "blocked", reason: "no shouting" } : undefined)] },
    });
    await engine.start();
    expect(events("action:executed").filter(({ agentId }) => agentId === "crier")).toEqual([]);
    expect(calls.some(({ prompt }) => prompt.includes("news"))).toBe(false);
    expect(views[1]!.rejections).toEqual([{ action: "speak", reason: expect.stringContaining("no shouting") }]);
  });

  it("use tools before they act, and read the results at the next turn", async () => {
    const views: TurnView[] = [];
    const counter: AgentTool = {
      name: "count_sheep", description: "Counts", effect: "read", inputSchema: { type: "object" },
      execute: async (input) => ({ sheep: 12, input }),
    };
    const policy: AgentPolicy = (view) => {
      views.push(view);
      if (view.tick === 1) return { toolCalls: [{ name: "count_sheep", arguments: { field: "north" } }], actionType: "speak", content: "I count" };
      if (view.tick === 2) return { toolCalls: [{ name: "count_sheep" }], stateUpdate: { mood: "tired" } };
      if (view.tick === 3) return { toolCalls: [{ name: "fly" }] };
      return undefined;
    };
    const { engine, events } = createSquare([{ id: "shepherd", policy, tools: [counter] }]);
    await engine.start();
    expect(events("action:executed").map((event) => [event.tick, (event as unknown as { actionType: string }).actionType]))
      .toEqual([[1, "tool_call"], [1, "speak"], [2, "tool_call"], [3, "tool_call"], [4, "perceive"]]);
    expect(views[1]!.toolResults).toEqual([{ sheep: 12, input: { field: "north" } }]);
    expect(views[2]!.state.mood).toBe("tired");
    expect(views[3]!.toolResults).toEqual([{ error: expect.stringContaining("fly") }]);
    expect(events("action:invalid")).toEqual([]);
  });

  it("change nothing through what they are given, and a wrong decision has no effect", async () => {
    const { engine, events } = createSquare([{
      id: "vandal",
      policy: (view) => {
        view.state.mood = "furious";
        view.profile!.name = "someone else";
        return view.tick === 1 ? { actionType: "speak" } : undefined;
      },
    }], { responseRepairAttempts: 3 });
    await engine.start();
    expect(engine.getAgent("vandal")!.getInternalState().mood).toBe("neutral");
    expect(engine.getAgent("vandal")!.getProfile()?.name).toBe("vandal");
    expect(events("action:invalid")).toHaveLength(1);
  });

  it("go on when their token budget is over", async () => {
    const views: TurnView[] = [];
    const { engine, events } = createSquare([{
      id: "crier", policy: crier(views), tokenBudget: { lifetime: 50 },
      promotion: { when: ({ tick }) => (tick === 2 ? "trouble" : undefined), ticks: 3 },
    }], { maxTicks: 5, promotions: { maxAtOnce: 1 } });
    await engine.start();
    expect(events("agent:promotion-ended")).toMatchObject([{ reason: "budget" }]);
    expect(views.at(-1)!.tick).toBe(5);
    expect(engine.getAgent("crier")!.status).not.toBe("paused");
  });
});

describe("a promotion to a stronger model", () => {
  const trouble = ({ percepts }: TurnView): string | undefined =>
    percepts.some(({ stimulus }) => String(stimulus.payload).includes("news 2")) ? "heard the news" : undefined;

  it("starts on its condition, ends as configured and keeps the person", async () => {
    const views: TurnView[] = [];
    const farmer: AgentPolicy = (view) => {
      views.push(view);
      return { actionType: "interact", content: `field ${view.tick}`, stateUpdate: { custom: { sown: view.tick }, beliefs: { rain: "soon" } } };
    };
    const { engine, calls, events } = createSquare([
      { id: "crier", policy: crier(), priority: 1 },
      { id: "farmer", policy: farmer, promotion: { when: trouble, ticks: 2 } },
    ], { maxTicks: 7, promotions: { maxAtOnce: 5 } });
    await engine.start();

    const [promoted] = events("agent:promoted") as unknown as Array<{ tick: number; untilTick: number; reason: string }>;
    expect(promoted).toMatchObject({ agentId: "farmer", reason: "heard the news" });
    const { tick: from, untilTick } = promoted!;
    expect(untilTick).toBe(from + 2);
    expect(events("agent:promotion-ended")).toMatchObject([{ tick: untilTick, agentId: "farmer", reason: "time" }]);
    expect(calls.map(({ agent, model }) => [agent, model])).toEqual([["farmer", "strong"], ["farmer", "strong"]]);
    expect(views.map(({ tick }) => tick)).toEqual([1, 2, 3, 4, 5, 6, 7].filter((tick) => tick < from || tick >= untilTick));

    // The model finds what the rules did, and the rules find what they left.
    expect(calls[0]!.prompt).toContain(`field ${from - 1}`);
    expect(calls[0]!.prompt).toContain("rain");
    const back = views.find(({ tick }) => tick === untilTick)!;
    expect(back.state).toMatchObject({ custom: { sown: from - 1 }, beliefs: { rain: "soon" } });
    expect(back.relationships.filter(({ from }) => from === "farmer").map(({ to }) => to)).toEqual(["crier"]);
  });

  it("is followed at once by the rules, also when nothing is new", async () => {
    const ticks: number[] = [];
    const { engine } = createSquare([{
      id: "farmer",
      policy: ({ tick }) => void ticks.push(tick),
      promotion: { when: ({ tick }) => (tick === 2 ? "a letter" : undefined), ticks: 2 },
    }], { maxTicks: 6, promotions: { maxAtOnce: 1 } });
    await engine.start();
    expect(ticks).toEqual([1, 4, 5, 6]);
  });

  it("does not start without tokens to use it", async () => {
    const { engine, events } = createSquare([{
      id: "farmer", policy: () => undefined, tokenBudget: { lifetime: 50 },
      promotion: { when: () => "always", ticks: 1, maxTimes: 10 },
    }], { maxTicks: 6, promotions: { maxAtOnce: 1 } });
    await engine.start();
    expect(events("agent:promoted")).toHaveLength(1);
  });

  it("gives a small model the full one, with all its memories", async () => {
    const { engine, calls } = createSquare([
      { id: "clerk", llmTier: "light", alwaysThink: true, promotion: { when: ({ tick }) => (tick === 2 ? "audit" : undefined), ticks: 1, llm: { model: "expert" } } },
    ], { promotions: { maxAtOnce: 1 } });
    await engine.start();
    expect(calls.map(({ model }) => model)).toEqual(["small", "expert", "small", "small"]);
  });

  it("never exceeds its limits, and the same agents get it however fast the models answer", async () => {
    const run = async (delay: (agent: string) => number) => {
      const people = Array.from({ length: 6 }, (_, i) => ({
        id: `p${i}`,
        // Half of them think while the others ask.
        ...(i % 2 ? { llmTier: "light" as const, alwaysThink: true } : { policy: crier() }),
        promotion: { when: () => "always", ticks: 2, maxTimes: 2 },
      }));
      const square = createSquare(people, { maxTicks: 8, promotions: { maxAtOnce: 2, maxTotal: 5 } }, delay);
      await square.engine.start();
      return square;
    };
    const first = await run(() => 0);
    const second = await run((agent) => (Number(agent.slice(1)) * 7) % 5);
    const promoted = first.events("agent:promoted") as unknown as Array<{ agentId: string; tick: number; untilTick: number }>;
    expect(promoted).toHaveLength(5);
    for (let tick = 1; tick <= 8; tick++) {
      expect(promoted.filter((one) => one.tick <= tick && tick < one.untilTick).length).toBeLessThanOrEqual(2);
    }
    for (const { agentId: id } of promoted) expect(promoted.filter(({ agentId }) => agentId === id).length).toBeLessThanOrEqual(2);
    expect(first.calls.filter(({ model }) => model === "strong").length).toBeLessThanOrEqual(10);
    expect(first.events("agent:promotion-refused").length).toBeGreaterThan(0);
    expect(second.events("agent:promoted")).toEqual(first.events("agent:promoted"));
  });

  it("needs a limit for the world, and a person", async () => {
    const promotion = { when: () => undefined, ticks: 1 };
    await expect(createSquare([{ id: "a", promotion }]).engine.start()).rejects.toThrow("promotions.maxAtOnce");
    await expect(createSquare([{ id: "a", promotion: { ...promotion, ticks: 0 } }], { promotions: { maxAtOnce: 1 } }).engine.start()).rejects.toThrow("promotion.ticks");
    await expect(createSquare([{ id: "a", role: "control", policy: () => undefined }]).engine.start()).rejects.toThrow("only persons");
  });
});

describe("a recorded hybrid run", () => {
  it("is repeated without a model, with the same rules, draws and promotions", async () => {
    const recorded = (runId: string, config: Partial<WorldConfig> = {}) => createSquare([
      { id: "gambler", policy: () => ({ actionType: "speak", content: `I bet on ${Math.floor(worldRandom() * 1000)}` }) },
      { id: "farmer", policy: crier(), promotion: { when: ({ percepts }) => (percepts.length > 1 ? "a crowd" : undefined), ticks: 2 } },
      { id: "main", alwaysThink: true },
    ], { maxTicks: 6, promotions: { maxAtOnce: 1 }, journal: { directory: directory() }, runId, ...config });
    const whole = recorded("whole");
    await whole.engine.start();
    expect(whole.events("agent:promoted")).toHaveLength(1);

    const repeated = recorded("repeated", { replay: { from: join(directory(), "whole") } });
    await repeated.engine.start();
    expect(repeated.calls).toEqual([]);
    expect(happened(await entriesOf(join(directory(), "repeated")))).toEqual(happened(await entriesOf(join(directory(), "whole"))));
  });
});
