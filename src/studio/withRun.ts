import type { IncomingMessage, ServerResponse } from "node:http";
import type { MultiWorldRegistry, RunQuery, StudioRun } from "./MultiWorldRegistry.js";
import { json, type RouteHandler } from "./StudioRouter.js";

export type RunHandler = (
  run: StudioRun,
  req: IncomingMessage,
  res: ServerResponse,
  params: Record<string, string>,
  query: Record<string, string | undefined>,
) => Promise<void>;

export type WithRun = (handler: RunHandler) => RouteHandler;

/** Gives a handler the run that `worldId` or `runId` in the address names. An unknown one is a 404. */
export function withRun(registry: MultiWorldRegistry): WithRun {
  return (handler) => async (req, res, params, query) => {
    const run = findRun(registry, query, res);
    if (run) await handler(run, req, res, params, query);
  };
}

/** The run, or nothing after having answered. */
export function findRun(registry: MultiWorldRegistry, query: RunQuery, res: ServerResponse): StudioRun | null {
  const run = registry.resolve(query);
  if (run) return run;
  if (query.worldId === undefined && query.runId === undefined) {
    json(res, { error: "No engine connected" }, 503);
  } else {
    json(res, { error: `Not found: ${[
      query.worldId === undefined ? "" : `world "${query.worldId}"`,
      query.runId === undefined ? "" : `run "${query.runId}"`,
    ].filter(Boolean).join(", ")}` }, 404);
  }
  return null;
}
