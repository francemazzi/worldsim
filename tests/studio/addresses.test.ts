// @ts-expect-error jsdom has no types of its own.
import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import { io, type Socket } from "socket.io-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioServer } from "../../src/studio/StudioServer.js";
import { useDirectory } from "../replay/helpers.js";
import { recordSquare } from "../replay/square.js";

const SCRIPT = readFileSync(new URL("../../src/studio/ui/app.js", import.meta.url), "utf8");
const directory = useDirectory();
let server: StudioServer;
const pages: any[] = [];
const sockets: Socket[] = [];

/** A run that is over, with a report that says how many actions there were. */
async function addRun(worldId: string, runId: string, actions: number): Promise<void> {
  const engine = await recordSquare(directory(), { config: { worldId, runId } });
  const metrics = { totalSpeaks: 0, ruleViolations: 0, totalTokens: 0, avgLatencyMs: 0, estimatedCost: { amount: 0, currency: "USD" } };
  const report = { summary: { worldId, totalTicks: 4, agentCount: 4, totalActions: actions, durationMs: 0 }, metrics, agents: [], timeline: [] };
  (server as any).addRun(engine, {}, () => report);
  server.markStopped(engine);
}

beforeEach(async () => {
  server = new StudioServer({ port: 0 });
  await server.start();
  await addRun("square", "first", 111);
  await addRun("square", "second", 222);
  await addRun("harbour", "third", 333);
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.close();
  for (const page of pages.splice(0)) page.window.close();
  await server.close();
});

/** A tab of the browser at this address, over the real server. */
async function open(address = "") {
  const page = new JSDOM('<div id="app"></div>', {
    runScripts: "outside-only", pretendToBeVisual: true, url: `http://localhost/${address}`, virtualConsole: new VirtualConsole(),
  });
  pages.push(page);
  const { window } = page;
  const { document } = window;
  const origin = `http://127.0.0.1:${server.getPort()}`;
  window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => ({ width: 10 }), set: () => true });
  window.io = (options: object) => {
    const socket = io(origin, { ...options, forceNew: true });
    sockets.push(socket);
    return socket;
  };
  // A request that the end of the test cuts off is nobody's failure.
  window.fetch = (path: string, options?: RequestInit) => fetch(`${origin}${path}`, options).catch((err: unknown) => {
    if (pages.includes(page)) throw err;
    return new Promise(() => {});
  });
  window.eval(SCRIPT);
  const text = (selector: string): string => document.querySelector(selector)?.textContent.replace(/\s+/g, " ").trim() ?? "";
  const shows = (selector: string, expected: string) => expect.poll(() => text(selector), { timeout: 3000 }).toContain(expected);
  const tab = {
    window, document, text, shows,
    address: (): Record<string, string> => Object.fromEntries(new URLSearchParams(window.location.hash.slice(1))),
    click: async (selector: string) => {
      await expect.poll(() => document.querySelector(selector), { timeout: 3000 }).not.toBeNull();
      document.querySelector(selector).click();
    },
    go: (name: string) => tab.click(`#nav [data-nav=${name}]`),
    /** The run on screen, once it has loaded. */
    run: (runId: string) => shows("#status", `Run: ${runId}`),
  };
  return tab;
}

describe("the address of a page of Studio", () => {
  it.each<[string, (tab: Awaited<ReturnType<typeof open>>) => Promise<void>, Record<string, string>, string, string]>([
    ["the dashboard", async () => {}, {}, "h1", "Dashboard"],
    ["the list of agents", (tab) => tab.go("agents"), { page: "agents" }, "h1", "Agents"],
    ["an agent", async (tab) => { await tab.go("agents"); await tab.click("[data-agent=bruno]"); }, { page: "agents", agent: "bruno" }, "#panel-title", "bruno"],
    ["the reasons of an action", async (tab) => { await tab.go("events"); await tab.click('[data-why="bruno:3:1"]'); }, { page: "events", action: "bruno:3:1" }, "#why-action", "bruno heard it 3"],
    ["the report", (tab) => tab.go("report"), { page: "report" }, "#page", "111"],
    ["a section of the report", async (tab) => { await tab.go("report"); await tab.click("[data-report-subtab=network]"); }, { page: "report", section: "network" }, "[data-report-subtab][aria-pressed=true]", "Network"],
    ["the runs", (tab) => tab.go("worlds"), { page: "worlds" }, "h1", "World Runs"],
    ["the perception of an agent", async (tab) => {
      await tab.go("perception");
      await tab.shows("h1", "Perception");
      const input = tab.document.getElementById("perception-agent");
      input.value = "ada";
      input.dispatchEvent(new tab.window.Event("change"));
    }, { page: "perception", agent: "ada" }, "#page", "Attended percepts"],
  ])("opens %s again, on the same run", async (_name, visit, expected, selector, content) => {
    // Not the latest run of its world, and not the default world.
    const tab = await open("#world=square&run=first");
    await tab.run("first");
    await visit(tab);
    await tab.shows(selector, content);
    await expect.poll(tab.address).toEqual({ ...expected, world: "square", run: "first" });

    const copy = await open(tab.window.location.hash);
    await copy.run("first");
    await copy.shows(selector, content);
    expect(copy.address()).toEqual(tab.address());
    expect(copy.text("#nav [aria-current=page]")).toBe(tab.text("#nav [aria-current=page]"));
  });

  it("goes back and forward, one step for each page, agent, section and world", async () => {
    const tab = await open();
    await tab.run("third");
    await tab.go("agents");
    await tab.click("[data-agent=ada]");
    await tab.shows("#panel-title", "ada");
    await tab.go("report");
    await expect.poll(() => tab.text("#panel")).toBe("");
    await tab.click("[data-report-subtab=dialogue]");
    await tab.shows("[aria-pressed=true]", "Dialogue");
    const selector = tab.document.getElementById("world-selector");
    selector.value = "square";
    selector.dispatchEvent(new tab.window.Event("change"));
    await tab.run("second");
    await tab.shows("#page", "Report");

    const back = () => tab.window.history.back();
    back();
    await tab.run("third");
    await tab.shows("[aria-pressed=true]", "Dialogue");
    back();
    await tab.shows("[aria-pressed=true]", "Overview");
    back();
    await tab.shows("#panel-title", "ada");
    await tab.shows("h1", "Agents");
    back();
    await expect.poll(() => tab.text("#panel")).toBe("");
    expect(tab.text("h1")).toBe("Agents");
    back();
    await tab.shows("h1", "Dashboard");
    tab.window.history.go(2);
    await tab.shows("#panel-title", "ada");
    expect(tab.address()).toEqual({ page: "agents", agent: "ada", world: "harbour", run: "third" });
  });

  it("does not make a step of a click on the page that is already open", async () => {
    const tab = await open();
    await tab.run("third");
    await tab.go("agents");
    await tab.shows("h1", "Agents");
    const steps = tab.window.history.length;
    await tab.go("agents");
    expect(tab.window.history.length).toBe(steps);
  });

  it("opens the event log with the reasons beside it, for an address of when they were a page", async () => {
    const tab = await open("#page=why&action=bruno:3:1&world=square&run=first");
    await tab.shows("#why-action", "bruno heard it 3");
    expect(tab.text("h1")).toBe("Event Log");
    expect(tab.address()).toEqual({ page: "events", action: "bruno:3:1", world: "square", run: "first" });
    await tab.click("#panel-close");
    await expect.poll(tab.address).toEqual({ page: "events", world: "square", run: "first" });
    await tab.run("first");
  });

  it("keeps an older run on screen while the latest one of its world goes on", async () => {
    const tab = await open("#world=square&run=first");
    await tab.run("first");
    const asked = vi.fn();
    sockets[0]!.onAnyOutgoing(asked);
    (server as any).io.emit("world:update", {
      worldId: "square", runId: "second", status: "running", tick: 9, activeAgents: 4, totalAgents: 4, eventCount: 999, events: [], statuses: {},
    });
    await tab.go("report");
    await tab.shows("#page", "111");
    expect(tab.text("#status")).toContain("Run: first");
    // Not even for a moment, and without asking the server again at each update.
    expect(asked).not.toHaveBeenCalled();
  });

  it("does not show a late answer about the run that was open before", async () => {
    const tab = await open("#page=report&world=square&run=first");
    await tab.shows("#page", "111");
    const answer = tab.window.fetch;
    const late: (() => void)[] = [];
    tab.window.fetch = async (path: string, options?: RequestInit) => {
      const response = await answer(path, options);
      if (path.includes("/live")) await new Promise<void>((resolve) => { late.push(resolve); });
      return response;
    };
    tab.window.location.hash = "#page=report&world=square&run=second";
    await expect.poll(() => late.length).toBe(1);
    tab.window.fetch = answer;
    tab.window.location.hash = "#page=report&world=harbour&run=third";
    await tab.shows("#page", "333");
    late[0]!();
    await new Promise((resolve) => { setTimeout(resolve, 200); });
    expect(tab.text("#page")).toContain("333");
  });

  it("opens a run from the list of the runs, and says which one is on screen", async () => {
    const tab = await open("#page=worlds&world=square&run=second");
    await tab.run("second");
    await tab.shows('[data-run="second"]', "On screen");
    await tab.click('[data-open-run="first"]');
    await tab.run("first");
    await tab.shows("h1", "Dashboard");
    expect(tab.address()).toEqual({ world: "square", run: "first" });
  });

  describe("that names something that is not there", () => {
    it.each([
      ["a run", "#page=agents&world=square&run=gone", { page: "agents", world: "square", run: "second" }],
      ["a world", "#page=agents&world=gone&run=gone", { page: "agents", world: "harbour", run: "third" }],
    ])("says so for %s, and shows the latest one", async (_name, address, expected) => {
      const tab = await open(address);
      await tab.run(expected.run);
      await tab.shows("#worlds [role=alert]", "no longer in Studio");
      expect(tab.address()).toEqual(expected);
      await tab.shows("#page", "4 agents");
      await tab.go("worlds");
      await tab.click('[data-open-run="first"]');
      await tab.run("first");
      expect(tab.document.querySelector("#worlds [role=alert]")).toBeNull();
    });

    it("says so for an agent, with a way out", async () => {
      const tab = await open("#page=agents&agent=nobody&world=square&run=first");
      await tab.shows("#panel", "not in this run");
      expect(tab.text("h1")).toBe("Agents");
      await tab.click("#panel-close");
      await expect.poll(tab.address).toEqual({ page: "agents", world: "square", run: "first" });
    });

    it("opens the dashboard for a page", async () => {
      const tab = await open("#page=constructor");
      await tab.run("third");
      expect(tab.text("h1")).toBe("Dashboard");
      expect(tab.address()).toEqual({ world: "harbour", run: "third" });
    });
  });

  describe("and the token", () => {
    const SECRET = "a-token-that-nobody-guesses";

    it("takes it out, and keeps the rest", async () => {
      const tab = await open(`#token=${SECRET}&page=agents&world=square&run=first`);
      expect(tab.window.location.href).not.toContain(SECRET);
      expect(tab.window.sessionStorage.getItem("worldsim-studio-token")).toBe(SECRET);
      await tab.run("first");
      await tab.shows("h1", "Agents");
      await tab.go("events");
      await tab.shows("h1", "Event Log");
      expect(tab.window.location.href).not.toContain(SECRET);
    });

    it("takes it out also in a page that is open", async () => {
      const tab = await open();
      await tab.run("third");
      tab.window.location.hash = `#token=${SECRET}`;
      await expect.poll(() => tab.window.sessionStorage.getItem("worldsim-studio-token")).toBe(SECRET);
      expect(tab.window.location.href).not.toContain(SECRET);
    });
  });

  it("does not change with the link that skips the menu", async () => {
    const tab = await open("#page=agents&world=square&run=first");
    await tab.run("first");
    await tab.click(".skip-link");
    expect(tab.document.activeElement.id).toBe("page");
    expect(tab.address()).toEqual({ page: "agents", world: "square", run: "first" });
  });
});
