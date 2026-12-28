import { hardRulesFor, SAFE_ACTION_TYPES } from "../../agents/ControlAgent.js";
import type { ActionGate, GateDecision, ProposalToReview } from "../../agents/internal/ActionGate.js";
import {
  evaluationOf,
  strictest,
  type EvaluationResult,
  type IdentifiedAction,
} from "../../agents/internal/verdicts.js";
import type { AgentAction, AgentState } from "../../types/AgentTypes.js";
import type { ActionProposal } from "../../types/GovernanceTypes.js";
import type { AgentTool } from "../../types/PluginTypes.js";
import type { TimelineMetadata } from "../../types/TimelineTypes.js";
import { isReadOnly } from "../../tools/toolEffects.js";
import { askControlAgents } from "./askControlAgents.js";
import type { WorldEngineRuntime } from "./WorldEngineRuntime.js";

interface Review {
  proposal: ActionProposal;
  action: IdentifiedAction;
  tool: AgentTool | undefined;
  /** The state of the world that the code checked. */
  checkedAt: number;
  /** Objections of plugins and code, then the answer of the control agents. */
  results: EvaluationResult[];
}

/**
 * `enforce` mode (ADR 007): propose, check in code, ask the control agents, then allow or reject.
 * Whatever goes wrong on the way is a rejection.
 */
export class GovernanceGate implements ActionGate {
  constructor(
    private readonly runtime: WorldEngineRuntime,
    /** The world was set up with a control agent, even if none is at work now. */
    private readonly governed: boolean,
    private readonly logEvent: (type: string, agentId: string, payload: unknown, metadata?: TimelineMetadata) => void,
  ) {}

  async review(items: ProposalToReview[]): Promise<Array<(timing?: TimelineMetadata) => Promise<GateDecision>>> {
    const reviews: Review[] = [];
    for (const item of items) reviews.push(await this.check(item));

    const open = reviews.filter((review) => !isRejected(review.results) && !(review.tool && isReadOnly(review.tool)));
    const answers = await this.ask(open.map((review) => review.action));

    return reviews.map((review) => async (timing) => {
      if (timing) review.action.metadata = { ...review.action.metadata, ...timing };
      const answer = answers.get(review.action.actionId);
      if (answer) review.results.push(answer);
      if (!isRejected(review.results) && review.checkedAt !== this.runtime.turnStage.version) {
        // Others have acted since: what was possible may not be any more.
        review.results = [...await this.objections(review), ...answer ? [answer] : []];
      }
      return this.decide(review);
    });
  }

  async record(action: AgentAction): Promise<AgentAction> {
    const recorded = await this.runtime.pluginRegistry.runHookWithTransform(
      "onAgentAction", action, this.stateOf(action),
    ) as AgentAction;
    await this.committed(recorded);
    return recorded;
  }

  async committed(action: AgentAction): Promise<void> {
    await this.runtime.pluginRegistry.runCommittedHooks(action, this.runtime.context);
  }

  private async check({ proposal, tool }: ProposalToReview): Promise<Review> {
    const { actionId, actorId: agentId, tick, intent } = proposal;
    const action: IdentifiedAction = { actionId, agentId, tick, ...intent };
    const review: Review = { proposal, action, tool, checkedAt: this.runtime.turnStage.version, results: [] };
    try {
      const proposed = await this.runtime.pluginRegistry.runProposalHooks(action, this.stateOf(action));
      review.action = { ...proposed, actionId, agentId, tick };
    } catch (error) {
      review.results.push(failedCheck(action, error));
      return review;
    }
    review.results = await this.objections(review);
    return review;
  }

  /** What code has to say about an action, in the world as it is now. */
  private async objections({ proposal, action, tool }: Review): Promise<EvaluationResult[]> {
    const results: EvaluationResult[] = [];
    try {
      const objection = tool ? await this.checkToolCall(action, tool) : undefined;
      if (objection) {
        results.push(evaluationOf(action, "blocked", { reason: objection }));
      } else {
        for (const { verdict, reason } of await this.runtime.pluginRegistry.runValidateHooks(action, this.runtime.context)) {
          results.push(evaluationOf(action, verdict, { reason }));
        }
        const { actionType, payload, metadata } = action;
        const checked: ActionProposal = { ...proposal, intent: { actionType, payload, metadata } };
        for (const check of this.runtime.config.governance?.checks ?? []) {
          const found = await check(checked, this.runtime.context);
          if (found) results.push(evaluationOf(action, found.verdict, { reason: found.reason }));
        }
      }
    } catch (error) {
      results.push(failedCheck(action, error));
    }
    return results;
  }

  private async checkToolCall(action: AgentAction, tool: AgentTool): Promise<string | undefined> {
    const { content, input } = (action.payload ?? {}) as { content?: unknown; input?: unknown };
    if (action.actionType !== "tool_call") {
      return typeof content === "string" ? content : "a plugin withheld this tool call";
    }
    if (typeof input !== "object" || input === null) return `"${tool.name}" needs an object as input`;
    const required = Array.isArray(tool.inputSchema.required) ? tool.inputSchema.required as string[] : [];
    const missing = required.filter((name) => (input as Record<string, unknown>)[name] == null);
    if (missing.length > 0) return `"${tool.name}" needs: ${missing.join(", ")}`;
    return tool.validate?.(input, {
      ...this.runtime.context,
      metadata: { ...this.runtime.context.metadata, currentAgentId: action.agentId },
    });
  }

  private async ask(actions: IdentifiedAction[]): Promise<Map<string, EvaluationResult>> {
    if (!this.governed || actions.length === 0) return new Map();
    let reason = "no control agent was at work";
    let answers = new Map<string, EvaluationResult>();
    try {
      // Sampling does not apply: an action nobody looked at could not be allowed.
      answers = await askControlAgents(this.runtime, actions);
    } catch (error) {
      reason = `the evaluation failed: ${messageOf(error)}`;
    }
    const hasRules = hardRulesFor(this.runtime.rulesContext!).length > 0;
    for (const action of actions) {
      if (answers.has(action.actionId)) continue;
      if (hasRules && !SAFE_ACTION_TYPES.has(action.actionType)) {
        answers.set(action.actionId, evaluationOf(action, "undecided", { reason }));
      }
    }
    return answers;
  }

  private async decide({ action, tool, results }: Review): Promise<GateDecision> {
    const { verdict, reason, suggestion } = strictest(results)
      ?? evaluationOf(action, "not_evaluated", { reason: tool && isReadOnly(tool) ? "read-only tool" : "nothing to evaluate" });
    const rejected = isRejected(results);
    const type = rejected ? "action:blocked" : verdict === "warned" ? "action:warned" : "action:executed";
    this.logEvent(type, action.agentId, {
      actionId: action.actionId,
      actionType: action.actionType,
      payload: action.payload,
      verdict,
      ...(reason ? { reason } : {}),
      ...(suggestion ? { suggestion } : {}),
    }, action.metadata);

    if (rejected) {
      const why = suggestion ? `${reason ?? verdict} (${suggestion})` : reason ?? verdict;
      await this.runtime.pluginRegistry.runRejectedHooks(
        action, { verdict: verdict === "undecided" ? "undecided" : "blocked", reason: why }, this.runtime.context);
      return { allowed: false, reason: why };
    }
    if (verdict === "warned") {
      action.governance = { verdict, ...(reason ? { reason } : {}), ...(suggestion ? { suggestion } : {}) };
    }
    if (tool) return { allowed: true, action };
    const approved = await this.runtime.pluginRegistry.runApprovedActionHooks(action, this.stateOf(action));
    return { allowed: true, action: { ...approved, actionId: action.actionId } };
  }

  private stateOf(action: AgentAction): AgentState {
    return {
      agentId: action.agentId,
      status: "running",
      currentMessages: [],
      loopCount: 0,
      ephemeralMemory: { worldId: this.runtime.context.worldId },
    };
  }
}

function isRejected(results: EvaluationResult[]): boolean {
  return results.some(({ verdict }) => verdict === "blocked" || verdict === "undecided");
}

function failedCheck(action: IdentifiedAction, error: unknown): EvaluationResult {
  return evaluationOf(action, "undecided", { reason: `a check failed: ${messageOf(error)}` });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
