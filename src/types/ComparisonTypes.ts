import type { JournalEntry } from "./JournalTypes.js";
import type { RecordedTick } from "./ReplayTypes.js";

export interface RunToCompare {
  /** The folder of the recorded run: the `directory` of its journal, then its `runId`. */
  from: string;
  /** Runs with the same group are replicas of each other. */
  group?: string | undefined;
}

/** A value at the end of a tick. Undefined when it is not known. */
export type RunMetric = (tick: RecordedTick) => number | undefined;

export interface CompareRunsOptions {
  /** Added to the ones that every comparison has. */
  metrics?: Record<string, RunMetric> | undefined;
}

export interface RunComparison {
  /** In the given order. The first is the one that others are compared with. */
  runs: ComparedRun[];
  /** The last tick that all the runs have. Later ones are left out. */
  untilTick: number;
  /** By metric. `actions`, `messages`, `toolCalls`, `blockedActions` and `tokens` add up since the start. */
  metrics: Record<string, MetricComparison>;
  /** By group: how much replicas differ, at `untilTick`. */
  groups: Record<string, Record<string, Spread>>;
  /** What makes the comparison weaker, or not fair. */
  warnings: string[];
}

export interface ComparedRun {
  runId: string;
  group?: string | undefined;
  /** Its last complete tick. */
  ticks: number;
  /** False if the run was interrupted, stopped or failed. */
  completed: boolean;
  models: string[];
  /** Where it stops being equal to the first run. Undefined if it never does. */
  divergence?: Divergence | undefined;
}

export interface Divergence {
  tick: number;
  /**
   * The first thing that is not the same, in the order in which the tick went. Everything after can
   * depend on it. When agents that think at the same time differ, it is one of their differences.
   */
  cause: DivergentEntry;
  /** How many entries of that tick are only in one of the two runs. */
  differences: number;
}

export interface DivergentEntry {
  type: JournalEntry["type"];
  /** The agent or entity. */
  subject?: string | undefined;
  /** What the first run has. Undefined if it has nothing like it. */
  first?: RecordedFact | undefined;
  /** What this run has. */
  here?: RecordedFact | undefined;
}

export type RecordedFact = Pick<JournalEntry, "id" | "facts" | "content">;

export interface MetricComparison {
  /** By run, then by tick from 0 to `untilTick`. */
  byTick: Array<Array<number | undefined>>;
  /** By run, at `untilTick`. */
  last: Array<number | undefined>;
  /** By run, `last` minus the one of the first run. */
  difference: Array<number | undefined>;
}

export interface Spread {
  /** Replicas in which the metric is known. */
  runs: number;
  mean: number;
  /** Of the sample, with n - 1. Undefined with one run. */
  standardDeviation?: number | undefined;
  min: number;
  max: number;
}
