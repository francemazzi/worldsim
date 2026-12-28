import type { AgentAction } from "../../types/AgentTypes.js";
import type { ActionProposal } from "../../types/GovernanceTypes.js";
import type { AgentTool } from "../../types/PluginTypes.js";
import type { TimelineMetadata } from "../../types/TimelineTypes.js";

export interface ProposalToReview {
  proposal: ActionProposal;
  /** The tool to run, when the proposal is a tool call. */
  tool?: AgentTool | undefined;
}

export type GateDecision =
  /** `action` is what may take effect: plugins may have changed it, for instance to redact it. */
  | { allowed: true; action: AgentAction }
  | { allowed: false; reason: string };

/** Decides what takes effect in a world that enforces its rules. */
export interface ActionGate {
  /**
   * Checks the proposals and asks the control agents, which can take long. Each function returned,
   * one per proposal and in the same order, decides. Call it when the action is about to take
   * effect: what others did in the meantime can change the answer. Nothing here ever throws.
   */
  review(items: ProposalToReview[]): Promise<Array<(timing?: TimelineMetadata) => Promise<GateDecision>>>;
  /** The action has taken effect: tells the plugins. */
  committed(action: AgentAction): Promise<void>;
  /** Shows plugins the record of tool calls that were reviewed one by one and have run. */
  record(action: AgentAction): Promise<AgentAction>;
}
