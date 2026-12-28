import {
  strictest,
  type EvaluationResult,
  type IdentifiedAction,
} from "../../agents/internal/verdicts.js";
import { asPart } from "../worldScope.js";
import type { WorldEngineRuntime } from "./WorldEngineRuntime.js";

/** Asks every control agent at work. Per action ID, the strictest answer; none if nobody was at work. */
export async function askControlAgents(
  runtime: WorldEngineRuntime,
  actions: IdentifiedAction[],
  samplingRate?: number,
): Promise<Map<string, EvaluationResult>> {
  const evaluations: EvaluationResult[] = [];
  for (const controlAgent of runtime.controlAgents) {
    if (!controlAgent.isActive) continue;
    evaluations.push(...await asPart(controlAgent.id, () => controlAgent.evaluateActions(
      actions,
      runtime.context,
      runtime.rulesContext!,
      samplingRate,
    )));
  }
  const byAction = new Map<string, EvaluationResult>();
  for (const { actionId } of actions) {
    const result = strictest(evaluations.filter((evaluation) => evaluation.actionId === actionId));
    if (result) byAction.set(actionId, result);
  }
  return byAction;
}
