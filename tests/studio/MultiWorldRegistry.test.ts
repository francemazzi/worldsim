import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vitest";
import { MultiWorldRegistry } from "../../src/studio/MultiWorldRegistry.js";
import type { SimulationReport } from "../../src/types/ReportTypes.js";

function createEngine(worldId: string, tick = 0): any {
  const runId = randomUUID();
  return {
    getRunId: () => runId,
    getContext: () => ({ worldId, tickCount: tick }),
    getStatus: () => "running",
    getEventLog: () => [],
    getAgentStatuses: () => ({}),
  };
}

function createReport(worldId: string, actions = 10): SimulationReport {
  return {
    summary: {
      worldId,
      totalTicks: 5,
      agentCount: 2,
      totalEvents: 0,
      totalActions: actions,
      durationMs: 1000,
      startedAt: new Date().toISOString(),
      stoppedAt: new Date().toISOString(),
    },
    timeline: [],
    agents: [],
    relationships: [],
    metrics: {
      totalInteractions: 0,
      totalSpeaks: 4,
      totalObservations: 2,
      totalToolCalls: 3,
      ruleViolations: 1,
      statusChanges: 0,
      totalTokens: 1000,
      avgLatencyMs: 120,
      estimatedCost: { amount: 0.02, currency: "USD" },
      averageMoodByTick: [],
      averageEnergyByTick: [{ tick: 1, avgEnergy: 70 }],
    },
    rawActions: [],
  };
}

describe("MultiWorldRegistry", () => {
  it("exposes the report of a running world", () => {
    const registry = new MultiWorldRegistry();
    registry.registerRun(createEngine("italy-milan", 2), {}, () => createReport("italy-milan"));
    const live = registry.getLiveReport("italy-milan");
    expect(live?.worldId).toBe("italy-milan");
    expect(live?.report?.summary.totalActions).toBe(10);
  });

  it("keeps stopped runs in history and compares runs", () => {
    const registry = new MultiWorldRegistry();
    const first = registry.registerRun(createEngine("italy-milan"), {}, () => createReport("italy-milan", 30));
    registry.stopRun(first);
    const second = registry.registerRun(createEngine("japan-tokyo"), {}, () => createReport("japan-tokyo", 10));
    registry.stopRun(second);

    expect(registry.compareRuns(first.runId, second.runId)?.metrics.totalActionsDelta).toBe(20);
    expect(registry.listRuns().map(({ worldId }) => worldId)).toEqual(["japan-tokyo", "italy-milan"]);
  });

  it("finds the run a request is about", () => {
    const registry = new MultiWorldRegistry();
    expect(registry.resolve({})).toBeNull();
    const [a, b, again] = ["a", "b", "a"].map((worldId) => registry.registerRun(createEngine(worldId)));

    expect(registry.resolve({})).toBe(a);
    expect(registry.resolve({ worldId: "b" })).toBe(b);
    expect(registry.resolve({ worldId: "a" })).toBe(again);
    expect(registry.resolve({ runId: a!.runId })).toBe(a);
    expect(registry.resolve({ worldId: "b", runId: a!.runId })).toBeNull();
    expect(registry.resolve({ worldId: "c" })).toBeNull();
    expect(registry.resolve({ runId: "c" })).toBeNull();

    registry.stopRun(again!);
    expect(registry.resolve({ worldId: "a" })).toBe(a);
    registry.stopRun(a!);
    expect(registry.resolve({})).toBe(b);
    expect(registry.resolve({ worldId: "a" })).toBe(again);
    registry.stopRun(b!);
    expect(registry.resolve({})).toBe(again);
    expect(registry.listWorlds()).toEqual([{ worldId: "a", status: "stopped" }, { worldId: "b", status: "stopped" }]);
  });
});
