import type { LLMAdapterFactory } from "../llm/LLMAdapterPool.js";
import type { WorldEngine } from "../engine/WorldEngine.js";
import type { CompareRunsOptions, RunComparison } from "./ComparisonTypes.js";
import type { WorldIntervention } from "./InterventionTypes.js";
import type { SimulationReport } from "./ReportTypes.js";
import type { ScenarioConfig, ScenarioPlan } from "./ScenarioTypes.js";
import type { LLMConfig } from "./WorldTypes.js";

/** Scenarios that come with the package, with a population of any size. */
export type BuiltInScenario = "agricultural-community";

interface WorldSource {
  /** Default: the provider in the environment variables, as for the command line. */
  llm?: LLMConfig | undefined;
  /** Another provider, or a fake model. */
  adapterFactory?: LLMAdapterFactory | undefined;
  /**
   * Folder for the journals, with everything agents read and write. Forks and comparisons need
   * them. Default: a temporary folder, removed when the process ends.
   */
  journal?: string | undefined;
  /**
   * Draws the population of a built-in scenario and the choices of the engine, such as who acts
   * first. It does not decide what a model answers. Default: `"worldsim"`.
   */
  seed?: string | number | undefined;
  /** Called with the engine of each world before it starts, also of forks, to add plugins, tools and agents. */
  setup?: ((engine: WorldEngine) => void) | undefined;
}

export interface CreateWorldOptions extends WorldSource {
  scenario: BuiltInScenario | ScenarioConfig;
  /** People in a built-in scenario, from 5 to 1,000. Default: 20. A scenario of your own has its own list. */
  population?: number | undefined;
  /**
   * - `"realistic"` (default): agents notice what their senses reach.
   * - `"simple"`: everybody hears everything.
   *
   * A scenario of your own that has `interaction` keeps it.
   */
  interaction?: "realistic" | "simple" | undefined;
}

/** Something that changes at the next tick. */
export type WorldChange =
  /** Everybody is told. */
  | { type: "announcement"; text: string }
  /** Only these agents read it. */
  | { type: "message"; to: string[]; text: string }
  /** The price of a good is multiplied, on top of earlier shocks. The scenario needs a market. */
  | { type: "price-shock"; resource: string; multiplier: number }
  /** The given keys of the state of an entity are replaced. */
  | { type: "entity"; id: string; state: Record<string, unknown> };

/** A world that runs a few ticks at a time. */
export interface World {
  readonly runId: string;
  /** Ticks completed so far, with those before a fork. */
  readonly tick: number;
  /** The folder of its journal. */
  readonly journal: string;
  /** For everything that this API does not have. Do not start or stop it. */
  readonly engine: WorldEngine;
  /**
   * Runs this many more ticks. Two calls with 50 are the same as one with 100.
   * It does not wait between ticks, whatever `tickIntervalMs` says.
   */
  run(ticks: number): Promise<void>;
  /** Applied at the start of the next tick, before anybody acts. */
  inject(change: WorldChange): this;
  /**
   * Another world with the same past, that from here goes its own way. Its first `run` repeats the
   * past from the journal, without calls to models.
   */
  fork(options?: ForkOptions): World;
  /** Compares it with others, tick by tick. This one is the reference. */
  compare(...others: World[]): Promise<RunComparison>;
  report(): SimulationReport | null;
  /** Ends the world. Its journal stays, so it can still be compared. */
  close(): Promise<void>;
}

export interface ForkOptions {
  /** For the choices of the engine from here on. Default: those of the parent go on. */
  seed?: string | number | undefined;
}

export interface CreateExperimentOptions extends WorldSource {
  /** From `compileScenario()` or `compileScenarioFile()`. Its `maxTicks` is the length of each run. */
  plan: ScenarioPlan;
}

export interface ExperimentDesign {
  /** What each branch changes. One without changes is the control. The first is the reference. */
  branches: Record<string, ReadonlyArray<WorldChange | Omit<WorldIntervention, "atTick">>>;
  /** The last tick that all the branches share. Default: 0. */
  forkAt?: number | undefined;
  /** Runs for each branch. Default: 3. From the second on, the engine draws other choices. */
  replicas?: number | undefined;
  metrics?: CompareRunsOptions["metrics"];
}

export interface ExperimentResult {
  runs: ExperimentRun[];
  /** Of the runs that reached their end. Undefined if fewer than two did. Replicas are in `groups`. */
  comparison?: RunComparison | undefined;
}

export interface ExperimentRun {
  branch: string;
  /** From 1. */
  replica: number;
  runId: string;
  journal: string;
  /** Why it did not reach its end. The others go on. */
  error?: string | undefined;
}

export interface Experiment {
  run(design: ExperimentDesign): Promise<ExperimentResult>;
}
