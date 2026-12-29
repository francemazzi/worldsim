import { z } from "zod";
import type { AgentAction } from "../../types/AgentTypes.js";

/**
 * - `allowed`, `warned`, `blocked`: a control agent said so, for this action.
 * - `undecided`: it was asked, and gave no usable answer.
 * - `not_evaluated`: it was not asked, for instance because of sampling.
 */
export type Verdict = "allowed" | "warned" | "blocked" | "undecided" | "not_evaluated";

export interface EvaluationResult {
  actionId: string;
  agentId: string;
  actionType: string;
  verdict: Verdict;
  reason?: string;
  suggestion?: string;
}

export type IdentifiedAction = AgentAction & { actionId: string };

/** Gives an ID to the actions that have none, or one already used in the list. */
export function withActionIds(actions: readonly AgentAction[]): IdentifiedAction[] {
  const used = new Set<string>();
  return actions.map((action) => {
    let actionId = action.actionId;
    for (let n = 1; !actionId || used.has(actionId); n++) {
      actionId = `${action.agentId}:${action.tick}:x${n}`;
    }
    used.add(actionId);
    return { ...action, actionId };
  });
}

export function evaluationOf(
  action: IdentifiedAction,
  verdict: Verdict,
  detail: { reason?: string | undefined; suggestion?: string | undefined } = {},
): EvaluationResult {
  return {
    actionId: action.actionId,
    agentId: action.agentId,
    actionType: action.actionType,
    verdict,
    ...(detail.reason ? { reason: detail.reason } : {}),
    ...(detail.suggestion ? { suggestion: detail.suggestion } : {}),
  };
}

const VerdictSchema = z.object({
  // Models also write "approved", the word of the versions before 2.0.
  verdict: z.enum(["allowed", "approved", "warned", "blocked"]).transform((word) => word === "approved" ? "allowed" : word),
  reason: z.string().nullish(),
  suggestion: z.string().nullish(),
});

/**
 * Reads the answer of a control agent. An action gets a verdict only if exactly
 * one valid entry carries its ID: anything else leaves it `undecided`.
 */
export function readVerdicts(answer: string, actions: readonly IdentifiedAction[]): EvaluationResult[] {
  const entries = parseEntries(answer);
  if (!entries) {
    return actions.map((action) =>
      evaluationOf(action, "undecided", { reason: "the control agent's answer is not a JSON list" }));
  }
  return actions.map((action) => {
    const own = entries.filter((entry) => (entry as { actionId?: unknown } | null)?.actionId === action.actionId);
    if (own.length !== 1) {
      return evaluationOf(action, "undecided", {
        reason: own.length === 0 ? "no verdict for this action" : "more than one verdict for this action",
      });
    }
    const parsed = VerdictSchema.safeParse(own[0]);
    if (!parsed.success) return evaluationOf(action, "undecided", { reason: "the verdict is not valid" });
    const { verdict, reason, suggestion } = parsed.data;
    return evaluationOf(action, verdict, { reason: reason ?? undefined, suggestion: suggestion ?? undefined });
  });
}

/** The JSON list in the answer, even after some text, or the single object some models write. */
function parseEntries(answer: string): unknown[] | undefined {
  for (const [open, close] of [["[", "]"], ["{", "}"]] as const) {
    const end = answer.lastIndexOf(close) + 1;
    for (let start = answer.indexOf(open); start !== -1 && start < end; start = answer.indexOf(open, start + 1)) {
      try {
        const parsed: unknown = JSON.parse(answer.slice(start, end));
        return (Array.isArray(parsed) ? parsed : [parsed]).map(unwrap);
      } catch {
        // Not here: try from the next bracket.
      }
    }
  }
  return undefined;
}

/**
 * Some models write the verdict as the text of a function call, `{ name, parameters: { … } }`: seen
 * with llama3.1, which gets a tool in the same request. The verdict inside is still explicit.
 */
function unwrap(entry: unknown): unknown {
  const { actionId, function: call, parameters, arguments: args } = (entry ?? {}) as Record<string, unknown>;
  if (actionId !== undefined) return entry;
  const inner = parameters ?? args ?? call;
  return typeof inner === "object" && inner !== null ? unwrap(inner) : entry;
}

/** Strictest first: with several control agents one rejection, or one missing answer, prevails. */
const STRICTNESS: readonly Verdict[] = ["blocked", "undecided", "warned", "allowed", "not_evaluated"];

export function strictest(results: readonly EvaluationResult[]): EvaluationResult | undefined {
  for (const verdict of STRICTNESS) {
    const found = results.find((result) => result.verdict === verdict);
    if (found) return found;
  }
  return undefined;
}
