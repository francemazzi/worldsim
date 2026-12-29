import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { io, type Socket } from "socket.io-client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { StudioServer } from "../../src/studio/StudioServer.js";

const get = async (path: string, method = "GET") => {
  const response = await fetch(`http://127.0.0.1:${studio.getPort()}${path}`, { method, ...(method === "POST" ? { body: '{"query":"q"}' } : {}) });
  return { status: response.status, body: await response.json() as any };
};

let studio: StudioServer;
let model: Server;
const clients: Socket[] = [];
const runs: Record<string, string> = {};

/** Sends a scenario with one agent and one relationship named after the world. */
async function start(world: string, maxTicks = 1, tickIntervalMs = 0): Promise<{ worldId: string; runId: string }> {
  const response = await fetch(`http://127.0.0.1:${studio.getPort()}/api/scenario/start`, {
    method: "POST",
    body: JSON.stringify({
      scenario: {
        name: world, maxTicks, tickIntervalMs,
        agents: ["ada", `only-in-${world}`].map((id) => ({ id, name: `${id} of ${world}`, role: "person", iterationsPerTick: 1 })),
        relationshipTypes: [{ id: `kin-${world}`, title: "t", description: "d" }],
        initialRelationships: [
          { from: "ada", to: `only-in-${world}`, type: `kin-${world}` },
          { from: `only-in-${world}`, to: "ada", type: `kin-${world}` },
        ],
      },
      llm: { apiKey: "test", model: world, baseURL: `http://127.0.0.1:${(model.address() as AddressInfo).port}` },
    }),
  });
  const body = await response.json() as { started: boolean; worldId: string; runId: string };
  expect(body).toMatchObject({ started: true, worldId: world });
  return body;
}

const isStopped = (worldId: string) => vi.waitFor(async () => {
  const { body } = await get("/api/worlds");
  expect(body.runs.filter((run: any) => run.worldId === worldId).every((run: any) => run.status === "stopped")).toBe(true);
}, 10_000);

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // Every agent says the name of its world, which is the name of its model.
  model = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk)).on("end", () => {
      const { model: world } = JSON.parse(Buffer.concat(chunks).toString());
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ id: "1", object: "chat.completion", created: 0, model: world, choices: [{
        index: 0, finish_reason: "stop", message: { role: "assistant", content: `{"actionType":"speak","content":"I live in ${world}."}` },
      }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    });
  });
  await new Promise<void>((resolve) => { model.listen(0, "127.0.0.1", resolve); });
  studio = new StudioServer({ port: 0 });
  await studio.start();
});
afterAll(async () => {
  for (const client of clients) client.close();
  await studio.close();
  await new Promise((resolve) => { model.close(resolve); });
  vi.restoreAllMocks();
});

const routes = (): { method: string; path: string }[] =>
  (studio as any).router.routes.map(({ method, pattern }: { method: string; pattern: RegExp }) =>
    ({ method, path: pattern.source.slice(1, -1).replaceAll("\\/", "/").replaceAll("([^/]+)", "unknown") }));
/** They do not take the id of a world in their address: they list everything, or start a run. */
const WITHOUT_WORLD = ["/api/worlds", "/api/scenarios", "/api/scenario/start"];

describe("Studio before any run", () => {
  it("says that nothing is loaded", async () => {
    expect((await get("/api/agents")).status).toBe(503);
    expect((await get("/api/report")).status).toBe(202);
    expect((await get("/api/stores")).body.live).toBe(false);
    expect((await get("/api/stores?worldId=nowhere")).status).toBe(404);
  });
});

describe("Studio with two worlds", () => {
  let before: Record<string, unknown>;
  const PATHS = ["/api/agents", "/api/events", "/api/world", "/api/graph", "/api/agents/ada", "/api/agents/ada/memories", "/api/agents/ada/relationships", "/api/stores", "/api/report", "/api/perception/status"];
  const read = async (query: string) => Object.fromEntries(await Promise.all(PATHS.map(async (path) => [path, await get(`${path}?${query}`)])));

  beforeAll(async () => {
    runs["roma"] = (await start("roma")).runId;
    await isStopped("roma");
    before = await read("worldId=roma");
    runs["oslo"] = (await start("oslo")).runId;
    await isStopped("oslo");
  });

  it("answers 404 for an unknown world or run on every endpoint that takes one", async () => {
    const taken = routes().filter(({ path }) => !WITHOUT_WORLD.includes(path));
    expect(taken.length).toBeGreaterThan(20);
    for (const { method, path } of taken) {
      if (path === "/api/reports/unknown/export.csv") {
        expect((await get(`${path}?dataset=agents`, method)).status, path).toBeGreaterThanOrEqual(400);
        continue;
      }
      const query = path.includes("/compare") ? "runId=x,y" : "worldId=nowhere";
      expect((await get(`${path}?${query}`, method)).status, `${method} ${path}`).toBe(404);
    }
    expect((await get("/api/agents?runId=nothing")).status).toBe(404);
    expect((await get(`/api/agents?worldId=oslo&runId=${runs["roma"]}`)).status).toBe(404);
  });

  it.each(["roma", "oslo"])("returns the agents, memories, relationships and report of %s", async (world) => {
    const other = world === "roma" ? "oslo" : "roma";
    for (const query of [`worldId=${world}`, `runId=${runs[world]}`]) {
      const answers = await read(query) as Record<string, { status: number; body: any }>;
      expect(Object.values(answers).map(({ status }) => status)).toEqual(PATHS.map(() => 200));
      expect(JSON.stringify(answers)).not.toContain(other);
      expect(answers["/api/agents/ada/memories"]!.body.memories.length).toBeGreaterThan(0);
      expect(answers["/api/graph"]!.body.relationships).toContainEqual(expect.objectContaining({ type: `kin-${world}` }));
      // Each once, and what one feels does not hide what the other does.
      const { relationships } = answers["/api/graph"]!.body;
      expect(relationships.filter((r: any) => r.type === `kin-${world}`).map((r: any) => r.from).sort()).toEqual(["ada", `only-in-${world}`]);
      expect(answers["/api/report"]!.body.summary.worldId).toBe(world);
    }
  });

  it("does not change what the first world answers when a second one is loaded", async () => {
    expect(await read("worldId=roma")).toEqual(before);
  });

  it("returns the latest world by default, or the one that has been running longest", async () => {
    expect((await get("/api/world")).body.worldId).toBe("oslo");
    await start("lima", 100, 50);
    await start("kyiv", 100, 50);
    expect((await get("/api/world")).body.worldId).toBe("lima");
    expect((await get("/api/graph")).body.relationships).toContainEqual(expect.objectContaining({ type: "kin-lima" }));
  });

  it("keeps two runs of the same world apart", async () => {
    const second = await start("roma");
    await isStopped("roma");
    expect(second.runId).not.toBe(runs["roma"]);
    const { body } = await get(`/api/worlds/roma/reports`);
    expect(body.runs.map((run: any) => run.runId)).toEqual([second.runId, runs["roma"]]);
  });

  it("sends commands and snapshots of the world they name", async () => {
    const client = io(`http://127.0.0.1:${studio.getPort()}`, { transports: ["websocket"], autoConnect: false });
    clients.push(client);
    const next = (event: string) => new Promise<any>((resolve) => { client.once(event, resolve); });
    const first = next("world:snapshot");
    client.connect();
    expect((await first).worldId).toBe("lima");

    const named = next("world:snapshot");
    client.emit("request:snapshot", { worldId: "kyiv" });
    expect((await named).worldId).toBe("kyiv");

    client.emit("command:pause", { agentId: "ada", worldId: "kyiv" });
    await vi.waitFor(async () => expect((await get("/api/agents/ada?worldId=kyiv")).body.status).toBe("paused"));
    expect((await get("/api/agents/ada?worldId=lima")).body.status).not.toBe("paused");

    const error = next("error");
    client.emit("command:pause", { agentId: "ada", worldId: "nowhere" });
    expect((await error).message).toContain("nowhere");
  });
});
