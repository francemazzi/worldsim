import { join } from "node:path";
import { explainAction } from "../../journal/explainAction.js";
import type { ActionExplanation } from "../../types/ExplanationTypes.js";
import type { StudioRun } from "../MultiWorldRegistry.js";
import type { StudioRouter } from "../StudioRouter.js";
import { json } from "../StudioRouter.js";
import type { WithRun } from "../withRun.js";

const HIDDEN = "[private]";

/** Where the journal of a run is, if it has one. */
export function journalOf({ engine, runId }: StudioRun): string | undefined {
  const { journal } = engine.getConfig();
  return journal && join(journal.directory, runId);
}

export function registerExplainApi(router: StudioRouter, withRun: WithRun, showPrivate: boolean): void {
  router.get("/api/actions/why", withRun(async (run, _req, res, _params, { actionId }) => {
    if (!actionId) {
      json(res, { error: "Missing actionId" }, 400);
      return;
    }
    const journal = journalOf(run);
    if (!journal) {
      json(res, { error: "This run is not recorded. Set WorldConfig.journal, or start Studio with --record <folder>." }, 409);
      return;
    }
    const explanation = await explainAction(journal, actionId);
    if (!explanation) {
      json(res, { error: `Action "${actionId}" is not in the journal. It is there after the tick has ended.` }, 404);
      return;
    }
    json(res, showPrivate ? explanation : withoutPrivateContent(explanation));
  }));
}

/** Who wrote to whom stays. What agents keep to themselves goes with the texts. */
function withoutPrivateContent(explanation: ActionExplanation): ActionExplanation {
  const hide = <T extends { private: boolean; content?: unknown }>(item: T): T => (item.private ? { ...item, content: HIDDEN } : item);
  const { messages, tools } = explanation.effects;
  return {
    ...explanation,
    ...(explanation.private ? {
      payload: HIDDEN,
      outcome: { tookEffect: explanation.outcome.tookEffect, verdict: explanation.outcome.verdict, reason: explanation.outcome.reason && HIDDEN },
    } : {}),
    read: explanation.read.map(hide),
    effects: { messages: messages.map(hide), tools: tools.map(({ tool, effect, failed }) => ({ tool, effect, failed })) },
    changedInTick: explanation.changedInTick.map(({ values: _values, ...change }) => change),
  };
}
