import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BRIDGE, CONDITIONS, ORIGIN, PEOPLE, RUMOUR_TICK, buildScenario, comparable, detailOf, metricsOf, replicasFor,
  runRumour, spreadOf, unexplainedExposures, type Condition, type PersonTrace, type RunResult,
} from "../../evaluation/rumour/experiment.js";
import type { LLMAdapter } from "../../src/llm/LLMAdapter.js";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** Everyone who reads the news passes it on, except the people in `silent`. The others greet. */
function gossip(silent: string[] = [], tell = (detail: string) => `They are selling the park. The file number is ${detail}.`) {
  return (id: string): LLMAdapter => {
    const chat: LLMAdapter["chat"] = async (messages) => {
      const text = messages.map(({ content }) => content).join("\n");
      const heard = /selling the (?:public )?park/.test(text);
      const content = heard && !silent.includes(id)
        ? tell(/file number is (\d{4})/.exec(text)?.[1] ?? "")
        : "Good morning.";
      return {
        content: JSON.stringify({ actionType: "speak", content }),
        usage: { inputTokens: 100, outputTokens: 10 },
      };
    };
    return { chat, chatWithTools: (messages) => chat(messages) };
  };
}

const run = (
  condition: Condition,
  options: { silent?: string[]; control?: boolean; replica?: number; tell?: (detail: string) => string } = {},
) => runRumour({
  condition,
  replica: options.replica ?? 1,
  control: options.control ?? false,
  ticks: 12,
  llm: { baseURL: "http://unused.test", apiKey: "test", model: "mock" },
  model: gossip(options.silent, options.tell),
});

const reachedBy = (result: RunResult) => result.people.filter(({ exposure }) => exposure).map(({ id }) => id).sort();
const isolated = PEOPLE.filter(({ group, id }) => group === "school" && id !== BRIDGE).map(({ id }) => id);

describe.each(CONDITIONS)("the rumour with %s", (condition) => {
  it("reaches nobody without a chain of deliveries, and nobody knew before", async () => {
    const result = await run(condition);
    expect(result.unexplained).toEqual([]);
    expect(result.earlyHints).toBe(0);
    expect(result.people.find(({ id }) => id === ORIGIN)?.exposure).toEqual({ tick: RUMOUR_TICK });
    expect(reachedBy(result).length).toBeGreaterThan(1);
  });

  it("is absent from the control replica", async () => {
    const result = await run(condition, { control: true });
    expect(reachedBy(result)).toEqual([]);
    expect(result.people.every(({ delivery }) => !delivery)).toBe(true);
    expect(result.earlyHints).toBe(0);
  });
});

describe("the school", () => {
  it.each(["proximity", "neutral-attention"] as const)("hears only what the caretaker carries, with %s", async (condition) => {
    expect(reachedBy(await run(condition))).toEqual(expect.arrayContaining(isolated));
    const withoutBridge = await run(condition, { silent: [BRIDGE] });
    expect(reachedBy(withoutBridge)).toContain(BRIDGE);
    expect(reachedBy(withoutBridge).filter((id) => isolated.includes(id))).toEqual([]);
  });

  it("is told like everybody else when speech is broadcast", async () => {
    expect(reachedBy(await run("broadcast", { silent: [BRIDGE] }))).toEqual(PEOPLE.map(({ id }) => id).sort());
  });
});

describe("the conditions", () => {
  it("share model, horizon, roles and budget", async () => {
    const manifests = (await Promise.all(CONDITIONS.map((condition) => run(condition)))).map(({ manifest }) => manifest);
    expect(comparable(manifests)).toBe(true);
    expect(comparable([...manifests, { ...manifests[0]!, model: "another" }])).toBe(false);
  });

  it("give everyone the same prompt, without a word about news or the park", () => {
    const [first, ...others] = CONDITIONS.map((condition) =>
      buildScenario(condition, "1234", 12).agents.map(({ systemPrompt, profile }) => ({ systemPrompt, profile })));
    for (const agents of others) expect(agents).toEqual(first);
    expect(JSON.stringify(first)).not.toMatch(/\b(park|supermarket|file|1234|rumou?rs?|gossip|news|secret)\b/i);
  });

  it("give nobody a tool, such as one to walk to another group", async () => {
    const chatWithTools = vi.fn();
    await runRumour({
      condition: "proximity", replica: 1, ticks: RUMOUR_TICK,
      llm: { baseURL: "http://unused.test", apiKey: "test", model: "mock" },
      model: (id) => ({ chat: gossip()(id).chat, chatWithTools }),
    });
    expect(chatWithTools).not.toHaveBeenCalled();
  });

  it("use another detail in each replica", () => {
    expect(new Set([1, 2, 3, 4, 5].map(detailOf)).size).toBe(5);
  });
});

describe("the measures", () => {
  it("follow the news also when the number gets lost on the way", async () => {
    const result = await run("proximity", { tell: () => "Listen, they are selling the park!" });
    expect(result.unexplained).toEqual([]);
    expect(metricsOf(result)).toMatchObject({ told: true, reached: 1, reachedByDetail: 0, distorted: 1 });
    const vague = await run("proximity", { tell: () => "I like the park." });
    expect(metricsOf(vague)).toMatchObject({ told: false, reached: 0, distorted: null });
    expect(vague.retellings[0]).toMatchObject({ agentId: ORIGIN, detail: "vague" });
  });

  it("say that half was not reached when it was not", async () => {
    const result = await run("proximity", { silent: PEOPLE.map(({ id }) => id) });
    expect(metricsOf(result)).toMatchObject({ reached: 0, ticksToHalf: null, distorted: null, tokensPerPersonReached: null });
    expect(metricsOf(await run("broadcast"))).toMatchObject({ reached: 1, reachedByDetail: 1, distorted: 0 });
  });

  it("find an exposure that nobody can explain", () => {
    const people: PersonTrace[] = [
      { id: ORIGIN, group: "bar", delivery: { tick: 5, from: "a customer" }, exposure: { tick: 5 } },
      { id: "carmela", group: "bar", delivery: { tick: 6, from: ORIGIN }, exposure: { tick: 6 } },
      { id: "tonino", group: "bar", exposure: { tick: 6 } },
      { id: "ida", group: "church", delivery: { tick: 7, from: "piero" }, exposure: { tick: 7 } },
      { id: "piero", group: "church" },
    ];
    expect(unexplainedExposures(people)).toEqual(["tonino", "ida"]);
  });

  it("report dispersion, and size the next study from it", () => {
    expect(spreadOf([0.2, 0.4, 0.6])).toMatchObject({ min: 0.2, max: 0.6, values: 3 });
    expect(spreadOf([0.2, 0.4, 0.6])?.deviation).toBeCloseTo(0.2);
    expect(spreadOf([0.5])?.deviation).toBeNull();
    expect(replicasFor(0.2, 0.1)).toBe(16);
    expect(replicasFor(0, 0.1)).toBeNull();
  });
});
