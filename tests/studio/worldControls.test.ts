import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { io, type Socket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFileSync } from "node:fs";
import { runScenarioFile } from "../../src/cli/runScenarioFile.js";
import { WorldEngine, studioPlugin } from "../../src/index.js";
import { StudioServer } from "../../src/studio/StudioServer.js";
import { useDirectory } from "../replay/helpers.js";

const directory = useDirectory();
let studio: StudioServer;
let model: Server;
let clients: Socket[] = [];

beforeEach(async () => {
  for (const method of ["log", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
  model = createServer((req, res) => {
    req.resume().on("end", () => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({
        id: "1", object: "chat.completion", created: 0, model: "m",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: '{"actionType":"speak","content":"Hello."}' } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
    });
  });
  await new Promise<void>((resolve) => { model.listen(0, "127.0.0.1", resolve); });
  studio = new StudioServer({ port: 0, record: directory() });
  await studio.start();
});
afterEach(async () => {
  for (const client of clients) client.close();
  clients = [];
  for (const { runId, status } of (await get("/api/worlds")).runs) if (status !== "stopped") await act("stop", { runId });
  await expect.poll(async () => (await get("/api/worlds")).runs.every((run: any) => run.status === "stopped"), { timeout: 8000 }).toBe(true);
  await studio.close();
  await new Promise((resolve) => { model.close(resolve); });
  vi.restoreAllMocks();
});

const url = (path: string): string => `http://127.0.0.1:${studio.getPort()}${path}`;
const get = async (path: string): Promise<any> => (await fetch(url(path))).json();
const act = async (action: string, which: Record<string, string>, headers = {}): Promise<{ code: number; body: any }> => {
  const response = await fetch(url(`/api/world/${action}?${new URLSearchParams(which)}`), { method: "POST", headers });
  return { code: response.status, body: await response.json() };
};
const world = (runId: string): Promise<any> => get(`/api/world?runId=${runId}`);
const listed = async (runId: string): Promise<any> => (await get("/api/worlds")).runs.find((run: any) => run.runId === runId);
const pastTick = (runId: string, tick: number) => expect.poll(async () => (await world(runId)).tick, { timeout: 8000 }).toBeGreaterThan(tick);
/** The tick of a world that no longer moves. */
async function settled(runId: string): Promise<number> {
  let last = -1;
  await expect.poll(async () => {
    const { tick } = await world(runId);
    const same = tick === last;
    last = tick;
    return same;
  }, { interval: 80, timeout: 8000 }).toBe(true);
  return last;
}
async function start(name: string, maxTicks = 100_000): Promise<string> {
  const response = await fetch(url("/api/scenario/start"), {
    method: "POST",
    body: JSON.stringify({
      scenario: { name, maxTicks, tickIntervalMs: 5, agents: [{ id: "ada", name: "Ada", role: "person", iterationsPerTick: 1, alwaysThink: true }] },
      llm: { apiKey: "test", model: "m", baseURL: `http://127.0.0.1:${(model.address() as AddressInfo).port}` },
    }),
  });
  const body: any = await response.json();
  expect(body).toMatchObject({ started: true });
  await pastTick(body.runId, 0);
  return body.runId;
}

async function freePort(): Promise<number> {
  const probe = createServer();
  const port = await new Promise<number>((resolve) => { probe.listen(0, "127.0.0.1", () => resolve((probe.address() as AddressInfo).port)); });
  await new Promise((resolve) => { probe.close(resolve); });
  return port;
}

describe("controlling a world from Studio", () => {
  it("pauses one run, goes on from the same tick and stops it, without touching another run of the same world", async () => {
    const [chosen, other] = [await start("village"), await start("village")];

    expect(await act("pause", { runId: chosen })).toEqual({ code: 200, body: { worldId: "village", runId: chosen, status: "paused" } });
    const tick = await settled(chosen);
    expect(await listed(chosen)).toMatchObject({ status: "paused" });
    expect((await listed(chosen)).stoppedAt).toBeUndefined();
    await pastTick(other, (await world(other)).tick + 2);
    expect((await world(chosen)).tick).toBe(tick);

    expect((await act("resume", { runId: chosen })).body.status).toBe("running");
    await pastTick(chosen, tick + 2);
    expect((await listed(chosen)).status).toBe("running");

    expect((await act("stop", { runId: chosen })).body.status).toBe("stopped");
    await expect.poll(async () => (await listed(chosen)).status).toBe("stopped");
    expect((await get(`/api/reports/${chosen}`)).report.summary.totalTicks).toBe((await world(chosen)).tick);
    await pastTick(other, (await world(other)).tick + 2);
    expect(await listed(other)).toMatchObject({ status: "running" });
  });

  it("stops a world that is paused, and keeps its final report", async () => {
    const runId = await start("village");
    await act("pause", { runId });
    const tick = await settled(runId);
    await act("stop", { runId });
    await expect.poll(async () => (await listed(runId)).status).toBe("stopped");
    expect((await get(`/api/reports/${runId}`)).report.summary.totalTicks).toBe(tick);
  });

  it("reaches its natural end after a pause", async () => {
    const runId = await start("village", 25);
    await act("pause", { runId });
    expect(await settled(runId)).toBeLessThan(25);
    await act("resume", { runId });
    await expect.poll(async () => listed(runId), { timeout: 8000 }).toMatchObject({ status: "stopped", tick: 25 });
  });

  it("shows why a run failed after a pause", async () => {
    const runId = await start("village");
    await act("pause", { runId });
    await settled(runId);
    const { engine } = (studio as any).worldRegistry.resolve({ runId });
    vi.spyOn(engine.runtime.clock, "increment").mockImplementation(() => { throw new Error("the clock broke"); });
    await act("resume", { runId });
    await expect.poll(async () => listed(runId)).toMatchObject({ status: "stopped", error: "the clock broke" });
  });

  it("refuses a command that names no world, an unknown one or one that is over", async () => {
    const runId = await start("village");
    for (const action of ["pause", "resume", "stop"]) {
      expect((await act(action, {})).code).toBe(400);
      expect((await act(action, { runId: "nothing" })).code).toBe(404);
    }
    expect((await world(runId)).status).toBe("running");
    await act("stop", { runId });
    await expect.poll(async () => (await listed(runId)).status).toBe("stopped");
    for (const action of ["pause", "resume", "stop"]) {
      expect(await act(action, { runId })).toMatchObject({ code: 409, body: { status: "stopped" } });
    }
  });

  it("refuses another site, and a caller without the token", async () => {
    const runId = await start("village");
    expect((await act("stop", { runId }, { Origin: "http://elsewhere.example" })).code).toBe(403);
    expect((await world(runId)).status).toBe("running");

    const guarded = new StudioServer({ port: 0, token: "a-token-for-this-test" });
    await guarded.start();
    const response = await fetch(`http://127.0.0.1:${guarded.getPort()}/api/world/stop?worldId=village`, { method: "POST" });
    await guarded.close();
    expect(response.status).toBe(401);
  });

  it("tells every open page which run changed", async () => {
    const runId = await start("village");
    const client = io(url(""), { transports: ["websocket"] });
    clients.push(client);
    await new Promise<void>((resolve) => { client.once("world:snapshot", () => resolve()); });
    const seen: any[] = [];
    client.on("world:status", (data) => seen.push(data));
    await act("pause", { runId });
    await act("resume", { runId });
    await act("stop", { runId });
    await expect.poll(() => seen.map(({ status }) => status)).toEqual(["paused", "running", "stopped", "stopped"]);
    expect(seen.every((data) => data.runId === runId)).toBe(true);
  });

  it("controls a world that code started with studioPlugin", async () => {
    const port = await freePort();
    const engine = new WorldEngine({ worldId: "coded", maxTicks: 100_000, tickIntervalMs: 5, llm: { baseURL: "http://offline.invalid", apiKey: "none", model: "m" } } as any);
    engine.use(studioPlugin({ engine, port, open: false }));
    const first = engine.start();
    const call = async (action: string) => (await fetch(`http://127.0.0.1:${port}/api/world/${action}?worldId=coded`, { method: "POST" })).json() as Promise<any>;
    const status = async () => ((await (await fetch(`http://127.0.0.1:${port}/api/worlds`)).json()) as any).runs[0].status;
    await expect.poll(() => engine.getStatus()).toBe("running");

    expect((await call("pause")).status).toBe("paused");
    await first;
    expect(await status()).toBe("paused");
    expect((await call("resume")).status).toBe("running");
    expect((await call("stop")).status).toBe("stopped");
    await expect.poll(status).toBe("stopped");
  });

  it("does not let the command line take a pause for the end", async () => {
    const port = await freePort();
    const file = `${directory()}/scenario.json`;
    writeFileSync(file, JSON.stringify({ name: "from-a-file", maxTicks: 20, tickIntervalMs: 5, agents: [{ id: "ada", name: "Ada", role: "person" }] }));
    let over = false;
    const run = runScenarioFile(file, {
      llm: { baseURL: `http://127.0.0.1:${(model.address() as AddressInfo).port}`, apiKey: "test", model: "m" },
      studio: { host: "127.0.0.1", port, token: undefined, open: false },
    }).then((result) => { over = true; return result; });
    const call = async (action: string): Promise<any> => (await fetch(`http://127.0.0.1:${port}/api/world/${action}?worldId=from-a-file`, { method: "POST" })).json();
    await expect.poll(async () => call("pause").catch(() => undefined)).toMatchObject({ status: "paused" });
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    expect(over).toBe(false);
    await call("resume");
    expect((await run).getReport()?.summary.totalTicks).toBe(20);
    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).toContain("Simulation complete");
  });
});
