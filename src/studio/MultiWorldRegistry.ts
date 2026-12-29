import type { WorldEngine } from "../engine/WorldEngine.js";
import type { StoreRefs } from "./StoreDetector.js";
import type { ScenarioPlan } from "../types/ScenarioTypes.js";
import type { LLMConfig } from "../types/WorldTypes.js";
import type {
  LiveReportResponse,
  NarrativeReport,
  ReportCompareResponse,
  SimulationReport,
  StoredRunSummary,
  TopicInsight,
} from "../types/ReportTypes.js";

/** Which run a request is about. */
export interface RunQuery {
  worldId?: string | undefined;
  runId?: string | undefined;
}

export interface StudioRun {
  runId: string;
  worldId: string;
  engine: WorldEngine;
  /** The stores of this run. Two runs never look into each other's. */
  stores: StoreRefs;
  /** "running" until it is over, also while it is paused. {@link statusOf} tells the two apart. */
  status: "running" | "stopped";
  startedAt: string;
  stoppedAt?: string;
  tick: number;
  /** Events logged so far. The engine keeps only the last of them. */
  eventCount: number;
  reportGetter?: (() => SimulationReport | null) | undefined;
  finalReport?: SimulationReport | undefined;
  topics?: TopicInsight[] | undefined;
  topicsUpdatedAt?: string | undefined;
  narrative?: NarrativeReport | undefined;
  narrativeUpdatedAt?: string | undefined;
  /** Why it did not reach its end. */
  error?: string | undefined;
  /** Set when it shares its first ticks with another run. */
  branch?: BranchOrigin | undefined;
  /** What it was made from, when Studio started it. Holds a key: never send it. */
  recipe?: { plan: ScenarioPlan; llm: LLMConfig } | undefined;
  withoutSecrets(text: string): string;
}

export interface BranchOrigin {
  runId: string;
  afterTick: number;
  /** Shared by its replicas. */
  name: string;
}

export interface RunOrigin {
  recipe?: StudioRun["recipe"];
  branch?: BranchOrigin | undefined;
}

/** What a person wants to know about a run. The engine says "stopped" earlier, while it is closing. */
export function statusOf(run: StudioRun): "running" | "paused" | "stopped" {
  return run.status === "running" && run.engine.getStatus() === "paused" ? "paused" : run.status;
}

export class MultiWorldRegistry {
  private runsById = new Map<string, StudioRun>();

  registerRun(
    engine: WorldEngine,
    stores: StoreRefs = {},
    reportGetter?: (() => SimulationReport | null) | undefined,
    { recipe, branch }: RunOrigin = {},
  ): StudioRun {
    const { worldId, tickCount } = engine.getContext();
    const run: StudioRun = {
      runId: engine.getRunId(),
      worldId,
      engine,
      stores,
      status: "running",
      startedAt: new Date().toISOString(),
      tick: tickCount,
      eventCount: engine.getEventLog().length,
      reportGetter,
      recipe,
      branch,
      withoutSecrets: (text) => (recipe?.llm.apiKey ? text.replaceAll(recipe.llm.apiKey, "[removed]") : text),
    };
    this.runsById.set(run.runId, run);
    return run;
  }

  stopRun(run: StudioRun, error?: string): void {
    run.status = "stopped";
    run.error = error === undefined ? undefined : run.withoutSecrets(error);
    run.stoppedAt = new Date().toISOString();
    run.tick = run.engine.getContext().tickCount;
    run.finalReport = run.reportGetter?.() ?? undefined;
  }

  /**
   * The run with this id, or the latest of this world, a running one first. Without an id: the
   * running one that started first, or the latest when none is running. Null when there is none.
   */
  resolve({ worldId, runId }: RunQuery): StudioRun | null {
    if (runId !== undefined) {
      const run = this.runsById.get(runId);
      return run && (worldId === undefined || run.worldId === worldId) ? run : null;
    }
    const runs = [...this.runsById.values()].filter((run) => worldId === undefined || run.worldId === worldId);
    const running = runs.filter(({ status }) => status === "running");
    return (worldId === undefined ? running[0] : running.at(-1)) ?? runs.at(-1) ?? null;
  }

  /** Each world once, as `resolve` would find it. Those that are over come last. */
  listWorlds(): Array<{ worldId: string; status: "running" | "paused" | "stopped" }> {
    const ids = new Set([...this.runsById.values()].map(({ worldId }) => worldId));
    return [...ids]
      .map((worldId) => ({ worldId, status: statusOf(this.resolve({ worldId })!) }))
      .sort((a, b) => Number(a.status === "stopped") - Number(b.status === "stopped"));
  }

  /** The latest first. */
  listRuns(worldId?: string): StoredRunSummary[] {
    const runs = [...this.runsById.values()].reverse().filter((run) => !worldId || run.worldId === worldId);

    return runs.map((w) => {
      const report = w.finalReport ?? w.reportGetter?.() ?? null;
      return {
        runId: w.runId,
        worldId: w.worldId,
        status: statusOf(w),
        startedAt: w.startedAt,
        stoppedAt: w.stoppedAt,
        tick: w.tick,
        totalActions: report?.summary.totalActions ?? 0,
        totalAgents: report?.summary.agentCount ?? 0,
        error: w.error,
        branch: w.branch,
        canBranch: w.recipe !== undefined && w.engine.getConfig().journal !== undefined,
      };
    });
  }

  getLiveReport(worldId?: string, runId?: string): LiveReportResponse | null {
    const state = this.resolve({ worldId, runId });
    if (!state) return null;
    const report = this.getRunReport(state.runId);
    return {
      ready: true,
      worldId: state.worldId,
      runId: state.runId,
      status: statusOf(state),
      tick: state.engine.getContext().tickCount,
      updatedAt: new Date().toISOString(),
      report,
    };
  }

  getRunReport(runId: string): SimulationReport | null {
    const run = this.runsById.get(runId);
    if (!run) return null;
    return run.finalReport ?? run.reportGetter?.() ?? null;
  }

  setRunTopics(runId: string, topics: TopicInsight[]): void {
    const run = this.runsById.get(runId);
    if (!run) return;
    run.topics = topics;
    run.topicsUpdatedAt = new Date().toISOString();
  }

  getRunTopics(runId: string): { topics: TopicInsight[]; updatedAt?: string } | null {
    const run = this.runsById.get(runId);
    if (!run?.topics) return null;
    return run.topicsUpdatedAt
      ? { topics: run.topics, updatedAt: run.topicsUpdatedAt }
      : { topics: run.topics };
  }

  setRunNarrative(runId: string, narrative: NarrativeReport): void {
    const run = this.runsById.get(runId);
    if (!run) return;
    run.narrative = narrative;
    run.narrativeUpdatedAt = narrative.generatedAt;
  }

  getRunNarrative(runId: string): { narrative: NarrativeReport; updatedAt?: string } | null {
    const run = this.runsById.get(runId);
    if (!run?.narrative) return null;
    return run.narrativeUpdatedAt
      ? { narrative: run.narrative, updatedAt: run.narrativeUpdatedAt }
      : { narrative: run.narrative };
  }

  compareRuns(runIdA: string, runIdB: string): ReportCompareResponse | null {
    const a = this.getRunReport(runIdA);
    const b = this.getRunReport(runIdB);
    const runA = this.runsById.get(runIdA);
    const runB = this.runsById.get(runIdB);
    if (!a || !b || !runA || !runB) return null;

    const avgEnergyA = average(
      a.metrics.averageEnergyByTick.map((x) => x.avgEnergy),
    );
    const avgEnergyB = average(
      b.metrics.averageEnergyByTick.map((x) => x.avgEnergy),
    );

    return {
      runIds: [runIdA, runIdB],
      worlds: [runA.worldId, runB.worldId],
      metrics: {
        totalActionsDelta: a.summary.totalActions - b.summary.totalActions,
        totalToolCallsDelta: a.metrics.totalToolCalls - b.metrics.totalToolCalls,
        totalSpeaksDelta: a.metrics.totalSpeaks - b.metrics.totalSpeaks,
        averageEnergyDelta: round(avgEnergyA - avgEnergyB),
        ruleViolationsDelta: a.metrics.ruleViolations - b.metrics.ruleViolations,
        totalTokensDelta: a.metrics.totalTokens - b.metrics.totalTokens,
        avgLatencyDelta: round(a.metrics.avgLatencyMs - b.metrics.avgLatencyMs),
        estimatedCostDelta: round(a.metrics.estimatedCost.amount - b.metrics.estimatedCost.amount),
      },
    };
  }
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  return values.reduce((acc, val) => acc + val, 0) / values.length;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}
