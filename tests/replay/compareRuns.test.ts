import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareRuns } from "../../src/index.js";
import type { AgentTool, JournalEntryType, JournalManifest, RunMetric, WorldConfig, WorldIntervention } from "../../src/index.js";
import { JOURNAL_FORMAT_VERSION, RunJournal } from "../../src/journal/RunJournal.js";
import { useDirectory } from "./helpers.js";
import { createVillage, type VillageOptions } from "./village.js";

const directory = useDirectory();
const runOf = (runId: string): string => join(directory(), runId);
const water: RunMetric = ({ entities }) => (entities["well"]?.["state"] as { quantity: number } | undefined)?.quantity;

async function run(runId: string, { interventions = [], options, ...config }: Partial<WorldConfig> & { interventions?: WorldIntervention[]; options?: VillageOptions } = {}) {
  const { engine } = createVillage({ journal: { directory: directory() }, runId, maxTicks: 4, ...config }, options);
  for (const intervention of interventions) engine.intervene(intervention);
  await engine.start();
}

type Step = [type: JournalEntryType, subject: string, content?: Record<string, unknown>];

/** A journal of one tick, for orders that are hard to get from a world. */
async function write(runId: string, steps: Step[]): Promise<void> {
  const journal = new RunJournal({ directory: directory() }, runId, "full", () => 1);
  await journal.open({ formatVersion: JOURNAL_FORMAT_VERSION, runId, config: {}, agents: [] } as unknown as JournalManifest);
  journal.record("tick:start");
  for (const [type, subject, content] of steps) journal.record(type, { subject, content });
  journal.record("tick:end");
  await journal.close();
}

describe("compareRuns", () => {
  it("finds no difference between equal runs", async () => {
    await Promise.all([run("a"), run("b", { maxConcurrentAgents: 1 })]);
    const { runs, metrics, untilTick } = await compareRuns([runOf("a"), runOf("b")], { metrics: { water } });
    expect(untilTick).toBe(4);
    expect(runs.map(({ divergence, completed, ticks }) => ({ divergence, completed, ticks }))).toEqual(Array(2).fill({ divergence: undefined, completed: true, ticks: 4 }));
    for (const { difference, byTick } of Object.values(metrics)) {
      expect(difference).toEqual([0, 0]);
      expect(byTick[1]).toEqual(byTick[0]);
    }
    expect(metrics["actions"]!.last[0]).toBeGreaterThan(4);
    expect(metrics["tokens"]!.last[0]).toBeGreaterThan(1000);
  });

  it("finds the rule that was changed, and when", async () => {
    const rule = { id: "no-bread", atTick: 8, rulesPatch: { add: [{ id: "no-bread", priority: 1, scope: "all" as const, instruction: "Nobody buys bread.", enforcement: "soft" as const }] } };
    await Promise.all([run("a", { maxTicks: 10 }), run("b", { maxTicks: 10, interventions: [rule] })]);
    const [first, second] = (await compareRuns([runOf("a"), runOf("b")])).runs;
    expect(first!.divergence).toBeUndefined();
    expect(second!.divergence).toMatchObject({ tick: 8, cause: { type: "intervention", first: undefined, here: { facts: { interventionId: "no-bread" } } } });
    expect(second!.divergence!.differences).toBeGreaterThan(1);
  });

  it("finds the first answer that was different", async () => {
    await Promise.all([run("a"), run("b", { options: { mood: "cross" } })]);
    const { divergence } = (await compareRuns([runOf("a"), runOf("b")])).runs[1]!;
    // The governor reads the rules before the first tick.
    expect(divergence).toMatchObject({ tick: 0, cause: { type: "model:call", subject: "governor" } });
    const [first, here] = [divergence!.cause.first!, divergence!.cause.here!];
    expect(here.content!["messages"]).toEqual(first.content!["messages"]);
    expect(here.content!["answer"]).not.toEqual(first.content!["answer"]);
  });

  it.each(["observe", "enforce"] as const)("finds the answer that the rest of its tick comes from (%s)", async (mode) => {
    const moods = ["angry", "sad", "proud", "shy"];
    const governance = { mode };
    await Promise.all([run("a", { governance }), ...moods.map((mood, i) => run(mood, { governance, options: { mood, moodFromTick: 1 + i % 2 } }))]);
    const { runs } = await compareRuns([runOf("a"), ...moods.map(runOf)]);
    runs.slice(1).forEach(({ divergence }, i) => {
      // Agents have two turns in a tick: the second one, and who acts in it, depend on the first.
      expect(divergence).toMatchObject({ tick: 1 + i % 2, cause: { type: "model:call", subject: "ada" } });
      const { first, here } = divergence!.cause;
      expect(here!.content!["messages"]).toEqual(first!.content!["messages"]);
      expect(here!.content!["answer"]).not.toEqual(first!.content!["answer"]);
    });
  });

  it.each(["observe", "enforce"] as const)("finds who acted first, when only the draw is different (%s)", async (mode) => {
    await Promise.all([run("a", { governance: { mode } }), run("b", { governance: { mode }, seed: "another" })]);
    const { divergence } = (await compareRuns([runOf("a"), runOf("b")])).runs[1]!;
    expect(divergence).toMatchObject({ tick: 1, cause: { type: "world:order", first: { facts: { round: 1 } }, here: { facts: { round: 1 } } } });
    const [first, here] = [divergence!.cause.first!, divergence!.cause.here!].map(({ facts }) => facts["agents"] as string[]);
    expect(here).not.toEqual(first);
    expect([...here!].sort()).toEqual([...first!].sort());
  });

  it("finds the tool that gave something else, and not the answer that follows it", async () => {
    const dice = (value: number): AgentTool => ({
      name: "throw_dice", description: "Throws a dice", effect: "simulated-write", inputSchema: { type: "object" }, execute: async () => ({ dice: value }),
    });
    await Promise.all([run("a", { options: { tools: [dice(1)] } }), run("b", { options: { tools: [dice(6)] } })]);
    const { divergence } = (await compareRuns([runOf("a"), runOf("b")])).runs[1]!;
    expect(divergence!.cause).toMatchObject({ type: "tool:call", first: { content: { result: { dice: 1 } } }, here: { content: { result: { dice: 6 } } } });
  });

  it("puts a call to a tool before what the tool did", async () => {
    const sms = (text: string): Step[] => [
      ["turn", "ada"], ["model:call", "ada"],
      // The journal has the message first: the call is written when it ends.
      ["message", "ada", { text }], ["tool:call", "ada", { result: text }],
    ];
    await Promise.all([write("a", sms("yes")), write("b", sms("no"))]);
    const { divergence } = (await compareRuns([runOf("a"), runOf("b")])).runs[1]!;
    expect(divergence).toMatchObject({ cause: { type: "tool:call", subject: "ada" }, differences: 4 });
  });

  it("finds a verdict that changed the next turn of the last agent at work", async () => {
    // Nothing marks a round in which one agent acts alone.
    const judged = (verdict: string): Step[] => [
      ["turn", "ada"], ["model:call", "ada"], ["model:call", "governor", { answer: verdict }], ["event", "ada", { verdict }],
      ["turn", "ada", { rejected: verdict }], ["model:call", "ada", { rejected: verdict }],
    ];
    await Promise.all([write("a", judged("allowed")), write("b", judged("blocked"))]);
    const { divergence } = (await compareRuns([runOf("a"), runOf("b")])).runs[1]!;
    expect(divergence!.cause).toMatchObject({ type: "model:call", subject: "governor" });
  });

  it("puts branches side by side, with a metric of the domain", async () => {
    const rain = (quantity: number) => [{ id: "rain", atTick: 4, entityState: { well: { quantity } } }];
    await run("base", { maxTicks: 3 });
    const branch = { replay: { from: runOf("base"), then: "live" as const }, options: { tools: [] } };
    await Promise.all([run("dry", branch), run("wet", { ...branch, interventions: rain(100) }), run("flood", { ...branch, interventions: rain(1000) })]);
    const comparison = await compareRuns([runOf("dry"), runOf("wet"), runOf("flood")], { metrics: { water } });
    const { byTick, last, difference } = comparison.metrics["water"]!;
    const past = byTick[0]!.slice(0, 4);
    expect(byTick.map((ticks) => ticks.slice(0, 4))).toEqual([past, past, past]);
    expect(past[0]).toBe(9);
    expect(last[1]).toBeGreaterThan(90);
    expect(last[2]! - last[1]!).toBeGreaterThan(800);
    expect(difference).toEqual([0, last[1]! - last[0]!, last[2]! - last[0]!]);
    expect(comparison.runs.map(({ divergence }) => divergence?.tick)).toEqual([undefined, 4, 4]);
  });

  it("says when runs should not be compared", async () => {
    await Promise.all([
      run("a"),
      run("b", { maxTicks: 6, llm: { baseURL: "http://unused.test", apiKey: "unused-credential", model: "another" } }),
    ]);
    const { warnings, untilTick, runs } = await compareRuns([runOf("a"), runOf("b")]);
    expect(untilTick).toBe(4);
    expect(runs.map(({ ticks }) => ticks)).toEqual([4, 6]);
    expect(warnings).toEqual([
      "The runs do not have the same length. They are compared up to tick 4 (a: 4, b: 6).",
      "The runs use different models (a: mock, b: another).",
      expect.stringMatching(/^Only one run each for a, b\. .*not the effect/),
    ]);
    await expect(compareRuns([runOf("a")])).rejects.toThrow("two runs or more");
  });

  it("says how much replicas differ", async () => {
    const amounts = [2, 4, 9];
    await Promise.all([
      ...amounts.map((quantity, i) => run(`dry-${i}`, { interventions: [{ id: "level", atTick: 4, entityState: { well: { level: quantity } } }] })),
      run("wet-0", { interventions: [{ id: "level", atTick: 4, entityState: { well: { level: 50 } } }] }),
    ]);
    const level: RunMetric = ({ entities }) => (entities["well"]?.["state"] as { level?: number } | undefined)?.level;
    const { groups, warnings } = await compareRuns([
      ...amounts.map((_, i) => ({ from: runOf(`dry-${i}`), group: "dry" })), { from: runOf("wet-0"), group: "wet" },
    ], { metrics: { level } });
    // Mean 5. Squares 9 + 1 + 16 = 26, divided by 2.
    expect(groups["dry"]!["level"]).toEqual({ runs: 3, mean: 5, standardDeviation: Math.sqrt(13), min: 2, max: 9 });
    expect(groups["wet"]!["level"]).toEqual({ runs: 1, mean: 50, standardDeviation: undefined, min: 50, max: 50 });
    expect(warnings).toEqual([expect.stringContaining("Only one run each for wet.")]);
  });

  it("works with runs recorded without texts", async () => {
    const journal = { directory: directory(), content: "none" as const };
    await Promise.all([run("a", { journal }), run("b", { journal, options: { mood: "cross" } })]);
    const { runs, metrics } = await compareRuns([runOf("a"), runOf("b")]);
    expect(runs[1]!.divergence!.tick).toBe(1);
    expect(metrics["actions"]!.last[0]).toBeGreaterThan(4);
    expect(metrics["averageEnergy"]!.last).toEqual([undefined, undefined]);
  });
});
