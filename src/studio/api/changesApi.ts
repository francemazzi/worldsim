import type { ChangeHistory } from "../ChangeHistory.js";
import type { StudioRun } from "../MultiWorldRegistry.js";
import type { StudioRouter } from "../StudioRouter.js";
import { json } from "../StudioRouter.js";
import type { WithRun } from "../withRun.js";

/** Who has changed since a moment of the run: its start, or an intervention. */
export function registerChangesApi(router: StudioRouter, withRun: WithRun, historyOf: (run: StudioRun) => ChangeHistory): void {
  router.get("/api/changes", withRun(async (run, _req, res, _params, { since }) => {
    const changes = historyOf(run).since(since || undefined);
    if (changes) json(res, changes);
    else json(res, { error: `Unknown moment "${since}"` }, 404);
  }));
}
