import { createServer, type Server } from "node:http";
import { readFileSync, writeFileSync } from "node:fs";
// @ts-expect-error jsdom has no types of its own.
import { JSDOM } from "jsdom";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { compareRuns } from "../../src/index.js";
import { StudioServer } from "../../src/studio/StudioServer.js";
import { VERSION } from "../../src/version.js";
import { useDirectory } from "../replay/helpers.js";

const SCRIPT = readFileSync(new URL("../../src/studio/ui/app.js", import.meta.url), "utf8");
const KEY = "key-only-for-this-test";
const directory = useDirectory();
let model: Server;
let studio: StudioServer;
let calls: string[] = [];
let page: any;

beforeAll(async () => {
  for (const method of ["log", "warn", "error"] as const) vi.spyOn(console, method).mockImplementation(() => {});
  model = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk)).on("end", () => {
      const body = Buffer.concat(chunks).toString();
      calls.push(body);
      const content = JSON.stringify({ actionType: "speak", content: body.includes("the well is closed") ? "Where do we get water?" : "A quiet day." });
      res.setHeader("Content-Type", "application/json");
      if (body.includes("the provider is down")) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }));
        return;
      }
      res.end(JSON.stringify({ id: "1", object: "chat.completion", created: 0, model: "m", choices: [{
        index: 0, finish_reason: "stop", message: { role: "assistant", content },
      }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
    });
  });
  await new Promise<void>((resolve) => { model.listen(0, "127.0.0.1", resolve); });
});
afterAll(async () => {
  await new Promise((resolve) => { model.close(resolve); });
  vi.restoreAllMocks();
});
beforeEach(() => { calls = []; });
afterEach(async () => {
  page?.window.close();
  page = undefined;
  await studio.close();
});

const url = (path: string): string => `http://127.0.0.1:${studio.getPort()}${path}`;
const get = async (path: string): Promise<any> => (await fetch(url(path))).json();
const post = async (path: string, body: unknown): Promise<any> =>
  (await fetch(url(path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
const runOf = async (runId: string): Promise<any> => (await get("/api/worlds")).runs.find((run: any) => run.runId === runId);
const ended = async (...runIds: string[]): Promise<void> => {
  for (const runId of runIds) await expect.poll(async () => (await runOf(runId)).status, { timeout: 8000 }).toBe("stopped");
};

/** Studio with a village that has run for 10 ticks. */
async function village({ record = true, diagnostics }: { record?: boolean; diagnostics?: boolean } = {}): Promise<string> {
  studio = new StudioServer({ port: 0, record: record ? directory() : undefined, diagnostics });
  await studio.start();
  const started = await post("/api/scenario/start", {
    scenario: {
      name: "village", maxTicks: 10, tickIntervalMs: 0,
      agents: ["ada", "bruno"].map((id) => ({ id, name: id, role: "person", iterationsPerTick: 1, alwaysThink: true })),
    },
    llm: { baseURL: `http://127.0.0.1:${(model.address() as any).port}`, apiKey: KEY, model: "m" },
  });
  expect(started).toMatchObject({ started: true });
  await ended(started.runId);
  return started.runId;
}

describe("branches started from Studio", () => {
  it("share the past without calls, and differ from the intervention on", async () => {
    const from = await village();
    const before = calls.length;
    const { runIds } = await post(`/api/branch?runId=${from}`, { afterTick: 8, replicas: 2, name: "Closed", intervention: { publicEvent: { text: "the well is closed" } } });
    await ended(...runIds);
    // Two ticks for real, two agents, two replicas.
    expect(calls.length - before).toBe(8);
    expect(await runOf(runIds[0])).toMatchObject({ tick: 10, branch: { runId: from, afterTick: 8, name: "Closed" }, canBranch: true });

    const answer = await get(`/api/compare?runId=${[from, ...runIds].join(",")}`);
    expect(answer.comparison.runs.map(({ divergence }: any) => divergence?.tick)).toEqual([undefined, 9, 9]);
    expect(answer.comparison.runs[1].divergence.cause.type).toBe("intervention");
    expect(answer.comparison.groups["Closed"].actions.runs).toBe(2);
    const inCode = await compareRuns([from, ...runIds].map((id, i) => ({ from: `${directory()}/${id}`, group: i ? "Closed" : undefined })));
    expect(answer.comparison).toEqual(JSON.parse(JSON.stringify(inCode)));
  });

  it("can be branched again, with the changes made before", async () => {
    const from = await village();
    const first = (await post(`/api/branch?runId=${from}`, { afterTick: 4, intervention: { publicEvent: { text: "the well is closed" } } })).runIds[0];
    await ended(first);
    const second = (await post(`/api/branch?runId=${first}`, { afterTick: 8, intervention: { publicEvent: { text: "the well is open" } } })).runIds[0];
    await ended(second);
    expect((await runOf(second)).error).toBeUndefined();
    const { comparison } = await get(`/api/compare?runId=${first},${second}`);
    expect(comparison.runs[1].divergence.tick).toBe(9);
  });

  it("show a failure without hiding the others, and export everything but credentials", async () => {
    const from = await village();
    const [good] = (await post(`/api/branch?runId=${from}`, { afterTick: 8, intervention: { publicEvent: { text: "the provider is down" } } })).runIds;
    await ended(good);
    // Someone changed what the model had answered: the world cannot be repeated.
    const file = `${directory()}/${from}/journal.jsonl`;
    writeFileSync(file, readFileSync(file, "utf8").replace("A quiet day.", "A loud day."));
    const [bad] = (await post(`/api/branch?runId=${from}`, { afterTick: 8 })).runIds;
    await ended(bad);
    expect((await runOf(bad)).error).toContain("tick");

    const response = await fetch(url(`/api/compare/export?runId=${from},${bad},${good}`));
    expect(response.headers.get("content-disposition")).toContain("worldsim-comparison.json");
    const text = await response.text();
    expect(text).not.toContain(KEY);
    const exported = JSON.parse(text);
    expect(exported).toMatchObject({
      worldsimVersion: VERSION, leftOut: [{ runId: bad, reason: expect.stringContaining("It failed") }],
      comparison: { runs: [{ runId: from }, { runId: good }], groups: { "Branch 1": { tokens: { runs: 1 } } } },
    });
    const [original, failed, other] = exported.runs;
    expect(original).toMatchObject({ runId: from, configuration: { engineVersion: VERSION, config: { maxTicks: 10 } }, tokens: 300, cost: { currency: "USD" }, errors: [] });
    expect(failed.errors).toMatchObject([{ type: "world:failed" }]);
    expect(other.errors[0]).toMatchObject({ tick: 9, error: expect.stringContaining("[removed]") });
  });

  it("say what is wrong with a request", async () => {
    const from = await village();
    const refused = async (body: unknown) => (await post(`/api/branch?runId=${from}`, body)).error as string;
    expect(await refused({ afterTick: 11 })).toContain("from 0 to 10");
    expect(await refused({ afterTick: 10 })).toContain("nothing after the last tick");
    expect(await refused({})).toContain("afterTick");
    expect(await refused({ afterTick: 8, replicas: 99 })).toContain("from 1 to 10");
    expect(await refused({ afterTick: 8, intervention: { rulesPatch: { json: ["/etc/hosts"] } } })).toContain("Not accepted");
    expect(await refused({ afterTick: 8, intervention: { privateMessage: { to: ["nobody"], text: "hello" } } })).toContain('no agent "nobody"');
    expect(await refused({ afterTick: 8, intervention: { entityState: { well: { open: false } } } })).toContain('no entity "well"');
    expect(await refused({ afterTick: 8, intervention: { publicEvent: { text: " " } } })).toContain("text is missing");
    expect(calls).toHaveLength(20);
    expect((await get("/api/worlds")).runs).toHaveLength(1);
  });

  it("need a recorded run", async () => {
    const from = await village({ record: false });
    expect((await runOf(from)).canBranch).toBe(false);
    expect((await post(`/api/branch?runId=${from}`, { afterTick: 8 })).error).toContain("--record");
  });
});

describe("the page of World Runs", () => {
  it("goes from a run to a branch and to its comparison", async () => {
    const from = await village();
    page = new JSDOM('<div id="app"></div>', { runScripts: "outside-only", pretendToBeVisual: true, url: "http://localhost/" });
    const { window } = page;
    const { document } = window;
    window.HTMLCanvasElement.prototype.getContext = () => null;
    const handlers: Record<string, (data?: unknown) => void> = {};
    window.io = () => ({ on: (name: string, handler: () => void) => { handlers[name] = handler; }, emit: () => {} });
    window.fetch = (path: string, options?: RequestInit) => fetch(url(path), options);
    window.eval(SCRIPT);
    handlers["connect"]!();
    const text = (selector: string): string => document.querySelector(selector)?.textContent.replace(/\s+/g, " ").trim() ?? "";
    const shows = (selector: string, expected: string) => expect.poll(() => text(selector), { timeout: 5000 }).toContain(expected);
    const click = (selector: string): void => document.querySelector(selector).click();

    await shows("#nav", "World Runs");
    click("#nav [data-nav=worlds]");
    await shows("#page", from.slice(0, 8));
    click(`[data-branch-run="${from}"]`);
    await shows("#branch-form", "Last tick in common");
    document.getElementById("branch-tick").value = "8";
    document.getElementById("branch-text").value = "the well is closed";
    click("#branch-start");
    await expect.poll(() => document.querySelectorAll("[data-run]").length, { timeout: 5000 }).toBe(2);
    const branch = (await get("/api/worlds")).runs.find((run: any) => run.branch).runId;
    await ended(branch);
    click("#compare-start");
    await shows(`[data-divergence="${branch}"]`, "first difference at tick 9: intervention");
    const marked = [...document.querySelectorAll(".compare-table .diverges")] as any[];
    expect(marked).toHaveLength(1);
    expect(marked[0].parentElement.firstElementChild.textContent).toBe("9");
    const { comparison } = await get(`/api/compare?runId=${from},${branch}`);
    expect(comparison.runs[1].divergence.tick).toBe(9);
  });
});
