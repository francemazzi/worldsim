import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { FORK_AT, RUNS, SHARED, compareWeeks, newsIn, recordedWeather, runWeek, type RunName } from "../../examples/irrigation-consortium/demo.mjs";
import { evaporationMm, shares, type WaterBook } from "../../examples/irrigation-consortium/water.mjs";
import type { RunComparison } from "../../src/index.js";

let directory: string;
let comparison: RunComparison;
const books = {} as Record<RunName, WaterBook>;
const warnings: unknown[] = [];

beforeAll(async () => {
  vi.stubGlobal("fetch", () => { throw new Error("The demo must not use the network."); });
  vi.spyOn(console, "warn").mockImplementation((text) => { warnings.push(text); });
  directory = mkdtempSync(join(tmpdir(), "irrigation-test-"));
  for (const name of RUNS) books[name] = await runWeek(directory, name);
  comparison = await compareWeeks(directory);
});
afterAll(() => {
  rmSync(directory, { recursive: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const last = (metric: string): Record<RunName, number> =>
  Object.fromEntries(RUNS.map((name, i) => [name, comparison.metrics[metric]!.last[i]])) as Record<RunName, number>;

describe("the irrigation consortium", () => {
  it.each(RUNS)("loses no water in the books: %s", (name) => {
    const { initial, inflow, losses, withdrawn, final } = books[name];
    expect(initial + inflow - losses - withdrawn).toBeCloseTo(final, 6);
    expect(last("stock")[name]).toBeCloseTo(final, 6);
    expect(last("north")[name] + last("south")[name]).toBeCloseTo(withdrawn, 6);
    expect(warnings.filter((text) => String(text).includes("FiniteResourcesPlugin"))).toEqual([]);
  });

  it("tells nobody the forecast before a recorded delivery", async () => {
    for (const name of RUNS) {
      const { known, delivered } = await newsIn(join(directory, name));
      expect(known).toEqual(delivered);
      expect(delivered).toEqual({
        technician: 5, consortium: 6, "farm-south": 6, ...(name === "no-policy" ? {} : { "farm-north": FORK_AT }),
      });
    }
  });

  it("has the same past in every branch", () => {
    expect(comparison.runs.map(({ divergence }) => divergence?.tick)).toEqual([undefined, FORK_AT, FORK_AT]);
    expect(comparison.runs.map(({ divergence }) => divergence?.cause.type)).toEqual([undefined, "intervention", "intervention"]);
    for (const { byTick } of Object.values(comparison.metrics)) {
      const [first, ...others] = byTick.map((values) => values.slice(0, FORK_AT));
      for (const other of others) expect(other).toEqual(first);
    }
  });

  it("shares the water as the two rules say", () => {
    expect(shares("equal", SHARED, [30, 10])).toEqual([450, 450]);
    expect(shares("area", SHARED, [30, 10])).toEqual([675, 225]);
    // By hand for one half day: 0.0023 x 16.6 x (29.15 + 17.8) x sqrt(14.5) = 6.83 mm.
    expect(evaporationMm({ maxCelsius: 36.4, minCelsius: 21.9, rainMm: 0 })).toBeCloseTo(6.826, 3);

    const givenAt = (run: number, farm: string, tick: number): number =>
      comparison.metrics[farm]!.byTick[run]![tick]! - comparison.metrics[farm]!.byTick[run]![tick - 1]!;
    // The southern farm needs less than an equal share, and the rest stays in the reservoir.
    const needOfSouth = evaporationMm(recordedWeather()[3]!) * 10 * 10 / 2;
    expect(needOfSouth).toBeLessThan(450);
    expect(givenAt(1, "north", FORK_AT)).toBeCloseTo(450, 6);
    expect(givenAt(1, "south", FORK_AT)).toBeCloseTo(needOfSouth, 6);
    expect(givenAt(2, "north", FORK_AT)).toBeCloseTo(675, 6);
    expect(givenAt(2, "south", FORK_AT)).toBeCloseTo(225, 6);
  });

  it("prints the result", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => { lines.push(String(line)); });
    await import("../../examples/irrigation-consortium/index.mjs");
    expect(lines.join("\n")).toContain("First difference from no-policy: equal at tick 8, area at tick 8.");
  });
});
