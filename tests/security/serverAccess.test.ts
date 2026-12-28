import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { io as connect, type Socket } from "socket.io-client";
import { StudioServer } from "../../src/studio/StudioServer.js";
import { WorldSimServer } from "../../src/streaming/WorldSimServer.js";
import { studioPlugin } from "../../src/studio/StudioPlugin.js";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { WorldConfig } from "../../src/types/WorldTypes.js";

const TOKEN = "test-token-0123456789";
const FOREIGN = "http://other.example";
const worldConfig = (): WorldConfig => ({
  worldId: "access",
  maxTicks: 1,
  tickIntervalMs: 0,
  llm: { baseURL: "http://127.0.0.1:9", apiKey: "fake", model: "fake" },
});

const cleanups: Array<() => Promise<unknown> | unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Reply {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

/** `fetch` does not let a caller set Host, so requests go through node:http. */
function request(
  port: number,
  path: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers ?? {} },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

/** Resolves to "connected" or to the reason the server refused the socket. */
function tryConnect(
  port: number,
  options: { origin?: string; token?: string; transport?: "websocket" | "polling" } = {},
): Promise<string> {
  return new Promise((resolve) => {
    const socket: Socket = connect(`http://127.0.0.1:${port}`, {
      transports: [options.transport ?? "websocket"],
      reconnection: false,
      forceNew: true,
      ...(options.origin ? { extraHeaders: { Origin: options.origin } } : {}),
      ...(options.token ? { auth: { token: options.token } } : {}),
    });
    cleanups.push(() => socket.disconnect());
    socket.on("connect", () => resolve("connected"));
    socket.on("connect_error", (err) => resolve(err.message));
  });
}

async function startStudio(options: ConstructorParameters<typeof StudioServer>[0] = {}) {
  const server = new StudioServer({ port: 0, ...options });
  await server.start();
  cleanups.push(() => server.close());
  return server.getPort();
}

async function startStreaming(options: ConstructorParameters<typeof WorldSimServer>[1] = {}) {
  const server = new WorldSimServer(worldConfig(), { port: 0, ...options });
  await server.listen();
  cleanups.push(() => server.close());
  return (server.getHttpServer().address() as AddressInfo).port;
}

describe("Studio HTTP access", () => {
  it("listens on loopback only by default", async () => {
    const server = new StudioServer({ port: 0 });
    await server.start();
    cleanups.push(() => server.close());
    const address = (server as unknown as { httpServer: http.Server }).httpServer.address() as AddressInfo;
    expect(address.address).toBe("127.0.0.1");
  });

  it("serves a local client and the page's own origin", async () => {
    const port = await startStudio();
    expect((await request(port, "/api/worlds")).status).toBe(200);
    const own = await request(port, "/api/worlds", { headers: { Origin: `http://127.0.0.1:${port}` } });
    expect(own.status).toBe(200);
    expect(own.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it.each([FOREIGN, "null", "not an origin"])("refuses origin %s", async (origin) => {
    const port = await startStudio();
    const reply = await request(port, "/api/scenario/start", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "text/plain" },
      body: "{}",
    });
    expect(reply.status).toBe(403);
    expect(reply.headers["access-control-allow-origin"]).toBeUndefined();
    const preflight = await request(port, "/api/scenario/start", { method: "OPTIONS", headers: { Origin: origin } });
    expect(preflight.status).toBe(403);
  });

  it("refuses a host name that is not local, as in DNS rebinding", async () => {
    const port = await startStudio();
    const reply = await request(port, "/api/worlds", { headers: { Host: `other.example:${port}` } });
    expect(reply.status).toBe(403);
  });

  it("refuses proxied requests when there is no token", async () => {
    const port = await startStudio();
    const reply = await request(port, "/api/worlds", { headers: { "X-Forwarded-For": "192.0.2.10" } });
    expect(reply.status).toBe(403);
  });

  it("allows a configured origin", async () => {
    const port = await startStudio({ corsOrigin: "http://localhost:5173" });
    const reply = await request(port, "/api/worlds", { headers: { Origin: "http://localhost:5173" } });
    expect(reply.status).toBe(200);
    expect(reply.headers["access-control-allow-origin"]).toBe("http://localhost:5173");
    expect((await request(port, "/api/worlds", { headers: { Origin: FOREIGN } })).status).toBe(403);
  });

  it("requires the token on the API, not on the page that asks for it", async () => {
    const port = await startStudio({ token: TOKEN });
    expect((await request(port, "/api/worlds")).status).toBe(401);
    expect((await request(port, "/api/worlds", { headers: { Authorization: "Bearer wrong-token-0123456789" } })).status).toBe(401);
    expect((await request(port, `/api/worlds?token=${TOKEN}`)).status).toBe(401);
    expect((await request(port, "/api/worlds", { headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
    expect((await request(port, "/")).status).toBe(200);
  });

  it("survives malformed requests", async () => {
    const port = await startStudio();
    expect((await request(port, "//")).status).toBe(400);
    expect((await request(port, "/api/worlds", { headers: { Host: "a b" } })).status).toBe(403);
    expect((await request(port, "/api/worlds")).status).toBe(200);
  });

  it("does not start exposed without a token", () => {
    expect(() => new StudioServer({ port: 0, host: "0.0.0.0" })).toThrow(/token/);
    expect(() => new StudioServer({ port: 0, host: "0.0.0.0", token: "short" })).toThrow(/16/);
    expect(() => new StudioServer({ port: 0, corsOrigin: "*" })).toThrow(/token/);
    expect(() => studioPlugin({ engine: new WorldEngine(worldConfig()), host: "0.0.0.0" })).toThrow(/token/);
  });

  it("starts exposed with a token", async () => {
    const port = await startStudio({ host: "0.0.0.0", token: TOKEN });
    const headers = { Host: "studio.example", Authorization: `Bearer ${TOKEN}` };
    expect((await request(port, "/api/worlds", { headers })).status).toBe(200);
    expect((await request(port, "/api/worlds", { headers: { Host: "studio.example" } })).status).toBe(401);
  });
});

describe.each([
  ["Studio", startStudio],
  ["WorldSimServer", startStreaming],
] as const)("%s sockets", (_name, start) => {
  it.each(["websocket", "polling"] as const)("accepts local clients and refuses foreign origins over %s", async (transport) => {
    const port = await start();
    expect(await tryConnect(port, { transport })).toBe("connected");
    expect(await tryConnect(port, { transport, origin: `http://127.0.0.1:${port}` })).toBe("connected");
    expect(await tryConnect(port, { transport, origin: FOREIGN })).not.toBe("connected");
  });

  it("requires the token", async () => {
    const port = await start({ token: TOKEN });
    expect(await tryConnect(port)).toBe("Unauthorized");
    expect(await tryConnect(port, { token: "wrong-token-0123456789" })).toBe("Unauthorized");
    expect(await tryConnect(port, { token: TOKEN })).toBe("connected");
  });
});

describe("WorldSimServer", () => {
  it("does not start exposed without a token", () => {
    expect(() => new WorldSimServer(worldConfig(), { host: "0.0.0.0" })).toThrow(/token/);
    expect(() => new WorldSimServer(worldConfig(), { corsOrigin: "*" })).toThrow(/token/);
  });

  it("keeps the access check when Socket.IO options are customised", async () => {
    const allowRequest = vi.fn((_req: unknown, done: (err: string | null, ok: boolean) => void) => done(null, true));
    const port = await startStreaming({ socketIOOptions: { cors: { origin: "*" }, allowRequest } });
    expect(await tryConnect(port, { origin: FOREIGN })).not.toBe("connected");
    expect(allowRequest).not.toHaveBeenCalled();
    expect(await tryConnect(port)).toBe("connected");
    expect(allowRequest).toHaveBeenCalled();
  });
});

describe("Scenarios sent to Studio", () => {
  const HOST_KEY = "fake-host-key";
  let modelCalls: string[];
  let modelUrl: string;

  beforeEach(async () => {
    vi.stubEnv("OPENAI_API_KEY", HOST_KEY);
    vi.stubEnv("OPENROUTER_API_KEY", "");
    vi.stubEnv("LLM_BASE_URL", "http://127.0.0.1:9/v1");
    for (const method of ["log", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
    modelCalls = [];
    const model = http.createServer((req, res) => {
      modelCalls.push(String(req.headers.authorization));
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        id: "x", object: "chat.completion", created: 0, model: "m",
        choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      }));
    });
    await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
    modelUrl = `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`;
    cleanups.push(() => new Promise((resolve) => { model.closeAllConnections(); model.close(resolve); }));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  const agent = { id: "a", role: "person", name: "A", iterationsPerTick: 1 };
  const scenario = { name: "sent", maxTicks: 1, tickIntervalMs: 0, agents: [agent] };
  async function send(body: unknown) {
    const port = await startStudio();
    return request(port, "/api/scenario/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it.each([
    ["address", () => ({ scenario, llm: { baseURL: modelUrl } })],
    ["headers", () => ({ scenario, llm: { headers: { "X-Test": "1" } } })],
    ["model", () => ({ scenario, llm: { model: "other" } })],
    ["address for one agent", () => ({ scenario: { ...scenario, agents: [{ ...agent, llm: { baseURL: modelUrl } }] } })],
  ])("cannot change the %s used with the host's key", async (_name, body) => {
    const reply = await send(body());
    expect(reply.status).toBe(400);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(modelCalls).toEqual([]);
  });

  it("can use another address with its own key", async () => {
    const reply = await send({ scenario, llm: { baseURL: modelUrl, apiKey: "fake-caller-key", model: "m" } });
    expect(reply.status).toBe(200);
    await vi.waitFor(() => expect(modelCalls.length).toBeGreaterThan(0));
    expect(new Set(modelCalls)).toEqual(new Set(["Bearer fake-caller-key"]));
  });

  it("cannot start programs through MCP servers", async () => {
    const mcp = [{ name: "x", transport: "stdio", command: "worldsim-test-command" }];
    const reply = await send({ scenario: { ...scenario, agents: [{ ...agent, mcp }] } });
    expect(reply.status).toBe(400);
    expect(reply.body).toContain("mcp");
  });

  it.each([
    ["outside the working folder", { json: ["/etc/hosts.json"] }],
    ["above the working folder", { json: ["../../outside.json"] }],
    ["of another type", { json: ["package-lock.yaml"] }],
    ["through a pattern", { pdf: ["../**/*.pdf"] }],
    ["as something other than a list", { json: "tests/rules/fixtures/valid-rules.json" }],
  ])("cannot read rule files %s", async (_name, rules) => {
    const reply = await send({ scenario: { ...scenario, rules } });
    expect(reply.status).toBe(400);
    expect(reply.body).toContain("rules");
  });

  it.each([
    ["a trigger", { trigger: { atTick: 1, addRules: ["/etc/hosts.json"] } }],
    ["an intervention", { interventions: [{ id: "i", atTick: 1, rulesPatch: { json: ["../../outside.json"] } }] }],
    ["a weather recording", { dataSources: { weather: { provider: "open-meteo", latitude: 1, longitude: 1, recording: "../../outside.json" } } }],
  ])("cannot read files through %s", async (_name, extra) => {
    const reply = await send({ scenario: { ...scenario, ...extra } });
    expect(reply.status).toBe(400);
    expect(reply.body).toContain("rules");
  });

  it("can read rule files inside the working folder", async () => {
    const reply = await send({
      scenario: { ...scenario, rules: { json: ["tests/rules/fixtures/valid-rules.json"] } },
      llm: { baseURL: modelUrl, apiKey: "fake-caller-key" },
    });
    expect(reply.status).toBe(200);
  });

  it.each([null, [], { scenario: null }, { scenario: { name: "x" } }, { scenario: { ...scenario, agents: [null] } }])(
    "refuses a malformed body %#",
    async (body) => {
      expect((await send(body)).status).toBe(400);
    },
  );
});
