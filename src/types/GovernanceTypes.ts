import type { AgentAction, AgentInternalState } from "./AgentTypes.js";
import type { WorldContext } from "./WorldTypes.js";

/**
 * - `observe`: actions take effect, then control agents judge them. Verdicts are only recorded.
 * - `enforce`: actions are judged first. Without a verdict that allows it, an action has no effect.
 */
export type GovernanceMode = "observe" | "enforce";

export interface GovernanceConfig {
  /** Default: `observe`. From version 2.0, `enforce` in a world with a control agent. */
  mode?: GovernanceMode | undefined;
  /** Rules written as code, for `enforce` mode. They run before any control agent is asked. */
  checks?: GovernanceCheck[] | undefined;
}

/** What an agent wants to do, before anything has happened. */
export interface ActionProposal {
  actionId: string;
  actorId: string;
  tick: number;
  /** Iteration of the agent within the tick, from 0. */
  round: number;
  /** Messages and stimuli the agent had in front of it. */
  observedIds: string[];
  /** For a tool call the payload is `{ toolName, input }`. */
  intent: Pick<AgentAction, "actionType" | "payload" | "metadata">;
  /** Changes the agent wants to make to its own state. */
  stateDelta?: Partial<AgentInternalState> | undefined;
}

/** Returns nothing when it has no objection. If it throws, the action is rejected. */
export type GovernanceCheck = (
  proposal: ActionProposal,
  ctx: WorldContext,
) => CheckObjection | undefined | Promise<CheckObjection | undefined>;

/** Why an action did not take effect. */
export interface ActionRejection {
  /** `undecided` when no usable verdict came, or a check failed. */
  verdict: "blocked" | "undecided";
  reason: string;
}

export interface CheckObjection {
  verdict: "blocked" | "warned";
  reason: string;
}
