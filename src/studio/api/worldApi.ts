import type { WorldStatus } from "../../types/WorldTypes.js";
import type { StudioRun } from "../MultiWorldRegistry.js";
import type { StudioRouter } from "../StudioRouter.js";
import { json } from "../StudioRouter.js";
import type { WithRun } from "../withRun.js";

const ACTIONS = ["pause", "resume", "stop"] as const;
export type WorldAction = (typeof ACTIONS)[number];

/**
 * `POST /api/world/pause`, `/resume` and `/stop`. They answer at once with the status that the engine
 * reports: a tick that is running still finishes.
 */
export function registerWorldApi(
  router: StudioRouter, withRun: WithRun, control: (run: StudioRun, action: WorldAction) => WorldStatus,
): void {
  for (const action of ACTIONS) {
    router.post(`/api/world/${action}`, withRun(async (run, _req, res, _params, { worldId, runId }) => {
      if (worldId === undefined && runId === undefined) {
        // Reading falls back to a default world. Acting on one that nobody named could end the wrong run.
        json(res, { error: "Say which world, with runId or worldId." }, 400);
      } else if (run.engine.getStatus() === "stopped") {
        json(res, { error: "This run is over.", status: "stopped" }, 409);
      } else {
        json(res, { worldId: run.worldId, runId: run.runId, status: control(run, action) });
      }
    }));
  }
}
