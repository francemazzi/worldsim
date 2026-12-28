import type { AgentAction } from "../../types/AgentTypes.js";
import type { ActionProposal } from "../../types/GovernanceTypes.js";
import type { AgentTool } from "../../types/PluginTypes.js";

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
  /** One decision per proposal, in the same order. It never throws. */
  review(items: ProposalToReview[]): Promise<GateDecision[]>;
  /** The action has taken effect: tells the plugins. */
  committed(action: AgentAction): Promise<void>;
  /** Shows plugins the record of tool calls that were reviewed one by one and have run. */
  record(action: AgentAction): Promise<AgentAction>;
}
