import type { FederationBoundary } from "../federation/types.js";
import type { RuleSet } from "./RulesTypes.js";
import type { Relationship } from "./GraphTypes.js";

/** Repeats a recorded run, with the answers it got then. */
export interface ReplayConfig {
  /** The folder of the recorded run: the `directory` of its journal, then its `runId`. */
  from: string;
  /** Last tick to repeat. Default: the last one that was recorded to its end. */
  untilTick?: number | undefined;
  /**
   * What follows.
   * - `"stop"` (default): the run ends there. Nothing outside is called.
   * - `"live"`: the world goes on from there with real models, tools and worlds.
   */
  then?: "stop" | "live" | undefined;
  /** For worlds of a federation that go on together. From `planFederationResume()`. */
  federation?: FederationBoundary | undefined;
}

/** What the journal of a run knows at the end of a tick. Nothing is executed to get it. */
export interface RecordedTick {
  /** 0 is the start of the world. */
  tick: number;
  /** By agent. The state it had, with `status`, `needs` and `location`. */
  agents: Record<string, Record<string, unknown>>;
  entities: Record<string, Record<string, unknown>>;
  relationships: Relationship[];
  ruleSets: RuleSet[];
  /** What was logged during the tick. */
  events: RecordedEvent[];
  /** What was left out of the journal, by type of entry. Empty if it was recorded in full. */
  omitted: string[];
}

export interface RecordedEvent {
  event: string;
  agentId?: string | undefined;
  actionId?: string | undefined;
  actionType?: string | undefined;
  verdict?: string | undefined;
  interventionId?: string | undefined;
  payload?: unknown;
}
