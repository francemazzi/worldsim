import type { EntityState } from "./EntityTypes.js";
import type { GeoLocation } from "./LocationTypes.js";
import type { Rule } from "./RulesTypes.js";
import type { PerceptionChannel } from "./StimulusTypes.js";

/**
 * Something that happens to the world from outside the simulation: a new policy,
 * a piece of news, a tip. It is applied once, at the start of its tick, before
 * the agents decide.
 */
export interface WorldIntervention {
  /** Unique within the run. */
  id: string;
  /**
   * Tick at which it takes effect, from 1 to `maxTicks`. Default: the first tick
   * whose agents have not started yet.
   */
  atTick?: number | undefined;
  /** Who or what caused it. Free text, kept in the event log. */
  cause?: string | undefined;
  /** Read by the recipients only. Any number of person agents. */
  privateMessage?: InterventionMessage | undefined;
  /** Something everybody may notice. */
  publicEvent?: InterventionEvent | undefined;
  /**
   * Changes the state of entities, by entity ID. The given keys replace the current ones and the
   * others stay. No agent is told: say who knows with `publicEvent` or `privateMessage`, here or in
   * another intervention.
   */
  entityState?: Record<string, EntityState> | undefined;
  /** Changes the rules in force. Their `scope` decides who gets them. */
  rulesPatch?: InterventionRulesPatch | undefined;
}

export interface InterventionMessage {
  to: string[];
  text: string;
  /** Sender shown to the recipients. Default: `"world"`. */
  from?: string | undefined;
}

export interface InterventionEvent {
  text: string;
  /** Source shown to the agents. Default: `"world"`. */
  from?: string | undefined;
  /**
   * Without a channel every person agent is told. With one, in perception mode,
   * the event is a stimulus: only agents with that sense, and in range, notice it.
   * Legacy mode has no senses, so there it always reaches everyone.
   */
  channel?: Exclude<PerceptionChannel, "language"> | undefined;
  /** Where it happens. Required for `sound`, `sight`, `smell` and `touch`. */
  position?: GeoLocation | undefined;
  rangeKm?: number | undefined;
  /** 0 to 1. Default: 1. */
  intensity?: number | undefined;
}

export interface InterventionRulesPatch {
  add?: Rule[] | undefined;
  /** JSON rule files whose rules are added. */
  json?: string[] | undefined;
  /** IDs of rules to remove. They are removed before the new ones are added. */
  remove?: string[] | undefined;
}

/** Written to the event log as `intervention:applied`, only after the effects took place. */
export interface InterventionRecord {
  interventionId: string;
  tick: number;
  cause?: string | undefined;
  /** The text of a private message is left out: the log has a wider audience. */
  privateMessage?: {
    recipients: string[];
    /** Recipients that had been stopped before this tick. */
    unreachable: string[];
  } | undefined;
  /** `cancelled` when a plugin's `onStimulusEmit` dropped the event. */
  publicEvent?: { text: string; recipients: string[]; cancelled: boolean } | undefined;
  /** Only the keys that were set. */
  entityState?: { entityId: string; before: EntityState; after: EntityState }[] | undefined;
  rulesPatch?: { added: string[]; removed: string[] } | undefined;
}
