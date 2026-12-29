import { createServer, type Server as HttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { Server as SocketIOServer } from "socket.io";
import { StudioRouter } from "./StudioRouter.js";
import { registerStoresApi } from "./api/storesApi.js";
import { registerAgentsApi } from "./api/agentsApi.js";
import { registerEventsApi } from "./api/eventsApi.js";
import { registerMemoryApi } from "./api/memoryApi.js";
import { registerGraphApi } from "./api/graphApi.js";
import { registerPersistenceApi } from "./api/persistenceApi.js";
import { registerVectorApi } from "./api/vectorApi.js";
import { registerReportApi } from "./api/reportApi.js";
import { registerScenarioApi, type ScenarioPreset } from "./api/scenarioApi.js";
import { registerPerceptionApi } from "./api/perceptionApi.js";
import { journalOf, registerExplainApi } from "./api/explainApi.js";
import { registerBranchApi, type BranchRequest } from "./api/branchApi.js";
import { registerChangesApi } from "./api/changesApi.js";
import { registerWorldApi, type WorldAction } from "./api/worldApi.js";
import { createScenario } from "../scenario/createScenario.js";
import type { StoreRefs } from "./StoreDetector.js";
import { STUDIO_DEFAULTS } from "./StudioConfig.js";
import { MultiWorldRegistry, type BranchOrigin, type RunOrigin, type RunQuery, type StudioRun } from "./MultiWorldRegistry.js";
import { ChangeHistory } from "./ChangeHistory.js";
import { forPage, LiveUpdates, numberedLog } from "./LiveUpdates.js";
import { withRun } from "./withRun.js";
import { ServerAccess, type ServerAccessOptions } from "../security/ServerAccess.js";
import type { WorldEngine } from "../engine/WorldEngine.js";
import type { SimulationReport } from "../types/ReportTypes.js";
import type { ReplayConfig } from "../types/ReplayTypes.js";
import type { WorldStatus } from "../types/WorldTypes.js";
import type {
  ServerToClientEvents,
  ClientToServerEvents,
  AgentSnapshot,
  WorldSnapshot,
} from "../streaming/types.js";

type TypedSocketIOServer = SocketIOServer<ClientToServerEvents, ServerToClientEvents>;

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

/** The page only runs its own scripts and cannot be framed by another site. */
const PAGE_HEADERS = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self' ws: wss:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; "),
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export class StudioServer {
  private httpServer: HttpServer;
  private io: TypedSocketIOServer;
  private router: StudioRouter;
  private port: number;
  private uiDir: string;
  private scenarioPresets: ScenarioPreset[];
  private worldRegistry: MultiWorldRegistry;
  private readonly live = new Map<StudioRun, LiveUpdates>();
  private readonly changes = new Map<StudioRun, ChangeHistory>();
  private access: ServerAccess;
  private readonly record: string | undefined;
  private readonly diagnostics: boolean;

  constructor(options: ServerAccessOptions & {
    engine?: WorldEngine | undefined;
    stores?: StoreRefs | undefined;
    port?: number | undefined;
    reportGetter?: (() => SimulationReport | null) | undefined;
    scenarioPresets?: ScenarioPreset[] | undefined;
    /** Folder for the journals of the scenarios started here. Default: they are not recorded. */
    record?: string | undefined;
    /** See {@link StudioOptions.diagnostics}. */
    diagnostics?: boolean | undefined;
  }) {
    this.record = options.record;
    this.diagnostics = options.diagnostics ?? options.token === undefined;
    this.access = new ServerAccess("WorldSim Studio", options);
    this.port = options.port ?? STUDIO_DEFAULTS.port;
    this.scenarioPresets = options.scenarioPresets ?? [];
    this.worldRegistry = new MultiWorldRegistry();

    // UI directory: at build time, static assets are copied to dist/studio/ui
    // Try multiple candidate paths since __dirname varies depending on bundler output
    let currentDir: string;
    try {
      currentDir = typeof __dirname !== "undefined" ? __dirname : fileURLToPath(new URL(".", import.meta.url));
    } catch {
      currentDir = process.cwd();
    }
    const candidates = [
      join(currentDir, "ui"),                    // dev: src/studio/ → src/studio/ui
      join(currentDir, "studio", "ui"),          // bundled lib: dist/ → dist/studio/ui
      join(currentDir, "..", "studio", "ui"),     // bundled cli: dist/cli/ → dist/studio/ui
    ];
    const defaultUiDir = join(currentDir, "ui");
    this.uiDir = candidates.find((d) => {
      try { return readFileSync(join(d, "index.html")).length > 0; } catch { return false; }
    }) ?? defaultUiDir;

    this.router = new StudioRouter();
    this.httpServer = createServer((req, res) => {
      this.handleRequest(req, res).catch(() => {
        // An address that cannot be parsed, for example. It must not end the process.
        if (!res.headersSent) res.writeHead(400);
        res.end();
      });
    });

    this.io = new SocketIOServer(this.httpServer, this.access.socketOptions()) as TypedSocketIOServer;
    this.io.use(this.access.socketMiddleware);

    this.registerRoutes();
    this.setupSocketHandlers();

    if (options.engine) this.addRun(options.engine, options.stores ?? {}, options.reportGetter);
  }

  getIO(): TypedSocketIOServer {
    return this.io;
  }

  /** The world of this engine has ended. What it left can still be read. */
  markStopped(engine: WorldEngine): void {
    for (const { runId } of this.worldRegistry.listRuns()) {
      const run = this.worldRegistry.resolve({ runId })!;
      if (run.engine === engine && run.status === "running") this.stop(run);
    }
  }

  private addRun(engine: WorldEngine, stores: StoreRefs, reportGetter?: () => SimulationReport | null, origin?: RunOrigin): StudioRun {
    const run = this.worldRegistry.registerRun(engine, stores, reportGetter, origin);
    this.sendStatus(run, "running");
    this.changes.set(run, new ChangeHistory(engine));
    this.live.set(run, new LiveUpdates(run, (update) => this.io.emit("world:update", update)));
    return run;
  }

  private stop(run: StudioRun, error?: string): void {
    this.worldRegistry.stopRun(run, error);
    this.live.get(run)?.flush();
    this.sendStatus(run, "stopped");
  }

  private sendStatus({ worldId, runId }: StudioRun, status: WorldStatus): void {
    this.io.emit("world:status", { worldId, runId, status });
  }

  /** Not awaited: a tick can take minutes, and the engine changes its status at once. */
  private control(run: StudioRun, action: WorldAction): WorldStatus {
    const { engine } = run;
    if (action === "pause") void engine.pause();
    else this.follow(run, engine[action]());
    const status = engine.getStatus();
    this.sendStatus(run, status);
    return status;
  }

  /** Records how a run ends. What the engine returns also resolves at a pause, which is not an end. */
  private follow(run: StudioRun, going: Promise<void>): void {
    going.then(() => {
      if (run.status === "running" && run.engine.getStatus() === "stopped") this.stop(run);
    }, (err: unknown) => {
      // Started and resumed in the same tick, it is followed twice.
      if (run.error !== undefined) return;
      const error = run.withoutSecrets(err instanceof Error ? err.message : String(err));
      console.error("[Studio] Scenario error:", error);
      this.stop(run, error);
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => {
      this.httpServer.listen(this.port, this.access.host, () => resolve());
    });
  }

  async close(): Promise<void> {
    await this.io.close(); // also closes the HTTP server
    if (!this.httpServer.listening) return;
    await new Promise<void>((resolve, reject) => {
      this.httpServer.close((err) => (err ? reject(err) : resolve()));
    });
  }

  /** The port in use, which differs from the configured one when that is 0. */
  getPort(): number {
    const address = this.httpServer.address();
    return address !== null && typeof address === "object" ? address.port : this.port;
  }

  private registerRoutes(): void {
    const run = withRun(this.worldRegistry);
    registerStoresApi(this.router, this.worldRegistry);
    registerAgentsApi(this.router, run);
    registerEventsApi(this.router, run);
    registerChangesApi(this.router, run, (of) => this.changes.get(of)!);
    registerPerceptionApi(this.router, run);
    registerWorldApi(this.router, run, (of, action) => this.control(of, action));
    registerExplainApi(this.router, run, this.diagnostics);
    registerMemoryApi(this.router, run);
    registerGraphApi(this.router, run);
    registerPersistenceApi(this.router, run);
    registerVectorApi(this.router, this.worldRegistry);
    registerReportApi(this.router, this.worldRegistry);

    registerBranchApi(this.router, this.worldRegistry, run, (from, request) => this.startBranches(from, request), this.diagnostics);

    registerScenarioApi(
      this.router,
      () => this.scenarioPresets,
      async (plan, llm) => {
        try {
          const { worldId, runId } = this.startScenario({ plan, llm });
          return { started: true, worldId, runId };
        } catch (err) {
          return { started: false, error: (err as Error).message };
        }
      },
    );
  }

  private startScenario(recipe: NonNullable<StudioRun["recipe"]>, branch?: BranchOrigin, replay?: ReplayConfig): StudioRun {
    const { engine, memoryStore, graphStore, getReport } = createScenario(recipe.plan, recipe.llm, {
      engine: this.record ? { journal: { directory: this.record }, replay } : {},
    });
    const run = this.addRun(engine, { memoryStore, graphStore }, getReport, { recipe, branch });

    // Not awaited: the answer says that it started.
    this.follow(run, engine.start());
    return run;
  }

  private startBranches(from: StudioRun, { afterTick, intervention, replicas, name }: BranchRequest): StudioRun[] {
    const { plan, llm } = from.recipe!;
    const count = new Set(this.worldRegistry.listRuns().flatMap(({ branch }) => branch?.name ?? [])).size + 1;
    const origin: BranchOrigin = { runId: from.runId, afterTick, name: name ?? `Branch ${count}` };
    const change = intervention && { ...intervention, id: `studio-branch-${plan.interventions.length + 1}`, atTick: afterTick + 1 };
    const recipe = { llm, plan: { ...plan, interventions: change ? [...plan.interventions, change] : plan.interventions } };
    const replay: ReplayConfig = { from: journalOf(from)!, untilTick: afterTick, then: "live" };
    return Array.from({ length: replicas }, () => this.startScenario(recipe, origin, replay));
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const decision = this.access.checkSource(req);
    if (!decision.allowed) {
      refuse(res, 403, decision.reason);
      return;
    }

    res.setHeader("Vary", "Origin");
    if (decision.crossOrigin) res.setHeader("Access-Control-Allow-Origin", decision.crossOrigin);

    // Handle CORS preflight
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization",
      });
      res.end();
      return;
    }

    // The page itself holds no data and is what asks the user for the token.
    const { pathname } = new URL(req.url ?? "/", "http://localhost");
    if (pathname.startsWith("/api/") && !this.access.hasToken(req)) {
      res.setHeader("WWW-Authenticate", "Bearer");
      refuse(res, 401, "Missing or invalid token");
      return;
    }

    // Try API routes first
    const handled = await this.router.handle(req, res);
    if (handled) return;

    // Serve static UI files
    this.serveStatic(req, res);
  }

  private serveStatic(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? "/", "http://localhost");
    let pathname = url.pathname;

    // SPA: all non-API, non-file routes serve index.html
    if (pathname === "/" || !pathname.includes(".")) {
      pathname = "/index.html";
    }

    const filePath = join(this.uiDir, pathname);
    const ext = extname(filePath);
    const contentType = MIME_TYPES[ext] ?? "application/octet-stream";

    try {
      const content = readFileSync(filePath);
      res.writeHead(200, { "Content-Type": contentType, ...PAGE_HEADERS });
      res.end(content);
    } catch {
      res.writeHead(404);
      res.end("Not found");
    }
  }

  private setupSocketHandlers(): void {
    this.io.on("connection", (socket) => {
      const fail = (message: string): void => { socket.emit("error", { message }); };
      const sendSnapshot = ({ worldId, runId }: RunQuery = {}): void => {
        const run = this.worldRegistry.resolve({ worldId, runId });
        if (run) socket.emit("world:snapshot", this.buildSnapshot(run));
        else if (runId !== undefined) fail(`Unknown run "${runId}"`);
        else if (worldId !== undefined) fail(`Unknown world "${worldId}"`);
      };
      const command = (worldId: string | undefined, act: (engine: WorldEngine) => void): void => {
        const run = this.worldRegistry.resolve({ worldId });
        if (!run) {
          fail(worldId === undefined ? "No world is loaded" : `Unknown world "${worldId}"`);
          return;
        }
        try {
          act(run.engine);
        } catch (err) {
          fail((err as Error).message);
        }
      };

      sendSnapshot();
      socket.on("command:pause", ({ agentId, reason, worldId }) =>
        command(worldId, (engine) => engine.pauseAgent(agentId, reason)));
      socket.on("command:resume", ({ agentId, worldId }) =>
        command(worldId, (engine) => engine.resumeAgent(agentId)));
      socket.on("command:stop", ({ agentId, reason, worldId }) =>
        command(worldId, (engine) => engine.stopAgent(agentId, reason)));

      socket.on("subscribe:agent", (agentId) => socket.join(`agent:${agentId}`));
      socket.on("unsubscribe:agent", (agentId) => socket.leave(`agent:${agentId}`));
      socket.on("subscribe:world", (worldId) => socket.join(`world:${worldId}`));
      socket.on("unsubscribe:world", (worldId) => socket.leave(`world:${worldId}`));
      socket.on("request:snapshot", (request) => sendSnapshot(request ?? {}));
    });
  }

  private buildSnapshot(run: StudioRun): WorldSnapshot {
    const { engine } = run;
    const ctx = engine.getContext();
    const statuses = engine.getAgentStatuses();
    const agents: AgentSnapshot[] = Object.entries(statuses).map(([id, status]) => {
      const agent = engine.getAgent(id);
      return {
        id,
        name: agent?.getProfile()?.name ?? id,
        role: agent?.role ?? "person",
        status,
        profile: agent?.getProfile(),
        state: agent?.getInternalState() ?? {
          mood: "neutral",
          energy: 100,
          goals: [],
          beliefs: {},
          knowledge: {},
          custom: {},
        },
      };
    });
    return {
      worldId: ctx.worldId,
      status: engine.getStatus(),
      tick: ctx.tickCount,
      agents,
      recentEvents: numberedLog(run).slice(-100).map(forPage),
      runId: run.runId,
      eventCount: run.eventCount,
      timestamp: new Date().toISOString(),
    };
  }
}

function refuse(res: ServerResponse, status: number, error: string): void {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error }));
}
