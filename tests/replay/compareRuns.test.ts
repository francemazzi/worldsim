import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compareRuns } from "../../src/index.js";
import type { RunMetric, WorldConfig, WorldIntervention } from "../../src/index.js";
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
