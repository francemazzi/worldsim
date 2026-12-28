import type { StudioRouter } from "../StudioRouter.js";
import { json } from "../StudioRouter.js";
import type { MultiWorldRegistry } from "../MultiWorldRegistry.js";
import { detectCapabilities } from "../StoreDetector.js";
import { findRun } from "../withRun.js";

export function registerStoresApi(router: StudioRouter, registry: MultiWorldRegistry): void {
  router.get("/api/stores", async (_req, res, _params, query) => {
    // Before the first run the page still asks which stores there are: none.
    if (registry.listRuns().length === 0 && query.worldId === undefined && query.runId === undefined) {
      json(res, detectCapabilities({}, false));
      return;
    }
    const run = findRun(registry, query, res);
    if (run) json(res, detectCapabilities(run.stores, true));
  });
}
