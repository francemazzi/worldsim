import type { IncomingMessage } from "node:http";
import { compareRuns } from "../../journal/compareRuns.js";
import { JournalReader } from "../../journal/JournalReader.js";
import type { RunComparison } from "../../types/ComparisonTypes.js";
import type { WorldIntervention } from "../../types/InterventionTypes.js";
import type { JournalManifest } from "../../types/JournalTypes.js";
import type { ScenarioPlan } from "../../types/ScenarioTypes.js";
import { VERSION } from "../../version.js";
import type { MultiWorldRegistry, StudioRun } from "../MultiWorldRegistry.js";
import type { StudioRouter } from "../StudioRouter.js";
import { json, readBody } from "../StudioRouter.js";
import type { WithRun } from "../withRun.js";
import { journalOf } from "./explainApi.js";

/** What someone asks for from the page. */
export interface BranchRequest {
  /** The last tick that the branch shares with the run. */
  afterTick: number;
  /** What is different from the next tick on. Without it the branch is a control. */
  intervention?: Pick<WorldIntervention, "cause" | "publicEvent" | "privateMessage" | "entityState"> | undefined;
  /** How many equal branches. */
  replicas: number;
  /** The name of the group they form in a comparison. */
  name?: string | undefined;
}

export type StartBranches = (from: StudioRun, request: BranchRequest) => StudioRun[];

/** Asked for something that cannot be done. The message goes to who asked. */
class BranchError extends Error {}

const MAX_REPLICAS = 10;
/** Rules are left out: they can name files of this computer. */
const CHANGES = ["cause", "publicEvent", "privateMessage", "entityState"] as const;

export function registerBranchApi(
  router: StudioRouter, registry: MultiWorldRegistry, withRun: WithRun, start: StartBranches, showPrivate: boolean,
): void {
  router.post("/api/branch", withRun(async (run, req, res) => {
    try {
      const request = await readRequest(req);
      if (!run.recipe) throw new BranchError("Only a scenario that was started from Studio can be branched here. In code, use WorldConfig.replay.");
      const journal = journalOf(run);
      if (!journal) throw new BranchError("This run is not recorded, so it cannot be repeated. Start Studio with --record <folder>.");
      const last = await lastTickOf(journal);
      if (request.afterTick > last) throw new BranchError(`The run has complete ticks from 0 to ${last}.`);
      if (request.afterTick >= run.recipe.plan.maxTicks) throw new BranchError("There is nothing after the last tick of the run.");
      checkNames(request, run.recipe.plan);
      json(res, { runIds: start(run, request).map(({ runId }) => runId) });
    } catch (err) {
      json(res, { error: (err as Error).message }, 400);
    }
  }));

  router.get("/api/compare", async (_req, res, _params, query) => {
    const runs = findRuns(registry, query.runId);
    if (typeof runs === "string") json(res, { error: runs }, 404);
    else json(res, { runs: runs.map(describe), ...(await compare(runs, showPrivate)) });
  });

  router.get("/api/compare/export", async (_req, res, _params, query) => {
    const runs = findRuns(registry, query.runId);
    if (typeof runs === "string") {
      json(res, { error: runs }, 404);
      return;
    }
    res.setHeader("Content-Disposition", 'attachment; filename="worldsim-comparison.json"');
    json(res, {
      worldsimVersion: VERSION,
      runs: await Promise.all(runs.map(async (run) => ({
        ...describe(run),
        configuration: await manifestOf(run),
        cost: registry.getRunReport(run.runId)?.metrics.estimatedCost ?? null,
        tokens: registry.getRunReport(run.runId)?.metrics.totalTokens ?? null,
        errors: run.engine.getEventLog()
          .filter(({ type }) => /:(error|failed)$/.test(type))
          .map(({ tick, type, agentId, payload }) => ({ tick, type, agentId, error: textOf(payload) }))
          .map((entry) => ({ ...entry, error: run.withoutSecrets(entry.error) })),
      }))),
      ...(await compare(runs, showPrivate)),
    });
  });
}

async function readRequest(req: IncomingMessage): Promise<BranchRequest> {
  const { afterTick, intervention, replicas = 1, name } = (await readBody(req) ?? {}) as Partial<BranchRequest>;
  if (!Number.isInteger(afterTick) || afterTick! < 0) throw new BranchError("afterTick must be a tick of the run, such as 8.");
  if (!Number.isInteger(replicas) || replicas < 1 || replicas > MAX_REPLICAS) throw new BranchError(`replicas must be from 1 to ${MAX_REPLICAS}.`);
  if (name !== undefined && typeof name !== "string") throw new BranchError("name must be a text.");
  const refused = Object.keys(intervention ?? {}).filter((key) => !(CHANGES as readonly string[]).includes(key));
  if (refused.length > 0) throw new BranchError(`Not accepted through Studio: ${refused.join(", ")}. An intervention here can have ${CHANGES.join(", ")}.`);
  return { afterTick: afterTick!, intervention, replicas, name: name?.trim() || undefined };
}

/** A name with a typo would end the branch only after it had started. */
function checkNames({ intervention }: BranchRequest, { agents, entities }: ScenarioPlan): void {
  const missing = (wanted: string[], known: Array<{ id: string }>): string => wanted.filter((id) => !known.some((one) => one.id === id)).join(", ");
  const { privateMessage, publicEvent, entityState } = intervention ?? {};
  if (privateMessage && !(Array.isArray(privateMessage.to) && privateMessage.to.length > 0)) throw new BranchError("Say who gets the message.");
  for (const said of [privateMessage, publicEvent]) {
    if (said && !(typeof said.text === "string" && said.text.trim())) throw new BranchError("The text is missing.");
  }
  const agent = missing(privateMessage?.to ?? [], agents);
  if (agent) throw new BranchError(`There is no agent "${agent}" in this world.`);
  const entity = missing(Object.keys(entityState ?? {}), entities);
  if (entity) throw new BranchError(`There is no entity "${entity}" in this world.`);
}

async function lastTickOf(journal: string): Promise<number> {
  let last = -1;
  for await (const { type, tick } of (await JournalReader.open(journal)).entries()) {
    if (type === "tick:end") last = tick;
    else if (type === "tick:start" && tick === 1) last = 0;
  }
  return last;
}

function findRuns(registry: MultiWorldRegistry, ids: string | undefined): StudioRun[] | string {
  const wanted = [...new Set((ids ?? "").split(",").filter(Boolean))];
  if (wanted.length < 2) return "Name two runs or more: ?runId=<first>,<second>";
  const runs = wanted.map((runId) => registry.resolve({ runId }));
  const missing = wanted.filter((_, i) => !runs[i]);
  return missing.length > 0 ? `Not found: ${missing.join(", ")}` : runs as StudioRun[];
}

/** One that failed is told apart, because it would cut the others to its length. */
async function compare(runs: StudioRun[], showPrivate: boolean): Promise<{ comparison: RunComparison | null; leftOut: Array<{ runId: string; reason: string }> }> {
  const leftOut: Array<{ runId: string; reason: string }> = [];
  const fit: Array<{ from: string; group: string | undefined }> = [];
  for (const run of runs) {
    const from = journalOf(run);
    const reason = run.error !== undefined ? `It failed: ${run.error}`
      : !from ? "It is not recorded"
        : run.status === "running" ? "It is still running" : undefined;
    if (reason || !from) leftOut.push({ runId: run.runId, reason: reason ?? "" });
    else fit.push({ from, group: run.branch?.name });
  }
  if (fit.length < 2) return { comparison: null, leftOut };
  const comparison = await compareRuns(fit);
  return { comparison: showPrivate ? comparison : withoutTexts(comparison), leftOut };
}

/** The first difference can be a prompt or a private message. */
function withoutTexts(comparison: RunComparison): RunComparison {
  const bare = <T extends { content?: unknown }>(fact: T | undefined): T | undefined => fact && { ...fact, content: undefined };
  return {
    ...comparison,
    runs: comparison.runs.map(({ divergence, ...run }) => ({
      ...run,
      divergence: divergence && { ...divergence, cause: { ...divergence.cause, first: bare(divergence.cause.first), here: bare(divergence.cause.here) } },
    })),
  };
}

function describe({ runId, worldId, status, tick, error, branch }: StudioRun): Pick<StudioRun, "runId" | "worldId" | "status" | "tick" | "error" | "branch"> {
  return { runId, worldId, status, tick, error, branch };
}

/** Written without credentials. Null if the run is not recorded. */
async function manifestOf(run: StudioRun): Promise<JournalManifest | null> {
  const journal = journalOf(run);
  return journal ? JournalReader.open(journal).then(({ manifest }) => manifest, () => null) : null;
}

function textOf(payload: unknown): string {
  const { error } = (payload ?? {}) as { error?: unknown };
  return typeof error === "string" ? error : JSON.stringify(payload) ?? "";
}
