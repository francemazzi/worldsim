/** Something an agent received, and could base a belief on. */
export interface Evidence {
  /** The ID of the stimulus or message. Everybody who received it has the same one. */
  id: string;
  /**
   * - `told`: somebody said it
   * - `perceived`: the agent noticed it with its own senses
   * - `initial`: it was in the state the agent started with
   */
  kind: "told" | "perceived" | "initial";
  tick: number;
  /** Who said it. */
  speakerId?: string | undefined;
  text: string;
}

export interface Belief {
  id: string;
  agentId: string;
  /** What it is about, for example the ID of an entity. */
  subject: string;
  claim: string;
  /** From 0 to 1. Computed from the evidence, not chosen by the model. */
  confidence: number;
  /** Who told the agent first. Undefined when it saw for itself, or always thought so. */
  sourceAgentId?: string | undefined;
  acquiredAtTick: number;
  /** What the agent received that supports it. Never empty. */
  evidenceIds: string[];
  /** Other beliefs of the same agent that cannot be true together with this one. */
  contradictedBy: string[];
}

export interface BeliefClaim {
  subject: string;
  claim: string;
  /** IDs of evidence the agent received. */
  evidenceIds: string[];
  /** IDs of beliefs of the same agent that this claim contradicts. */
  contradicts?: string[] | undefined;
}

/** A point of the confidence curve. */
export interface BeliefChange {
  tick: number;
  confidence: number;
  /** The new evidence, or the belief that contradicts or whose support changed. */
  because: string[];
}

/** One step from a belief back to who first said it. */
export interface BeliefStep {
  agentId: string;
  /** What this agent believed when it spoke, or believes, for the first step. Undefined when it never recorded one. */
  belief?: Belief | undefined;
  /** What the belief rests on, and who said it. The next step is about that speaker. */
  evidence?: Evidence | undefined;
}
