// @ts-expect-error jsdom has no types of its own, and one test does not need them.
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const SCRIPT = readFileSync(new URL("../../src/studio/ui/app.js", import.meta.url), "utf8");
const MANY = 10_000;

const event = (seq: number, type = "action:executed") =>
  ({ seq, type, tick: Math.floor(seq / 100), agentId: `a${seq}`, payload: "hello", metadata: { tickSequence: seq % 100 } });
const agent = (i: number) => ({ id: `a${i}`, name: `Agent ${i}`, role: "person", status: "running", state: { mood: "calm", energy: 50, goals: [] } });

let page: any;
afterEach(() => page.window.close());

/** The page of Studio, with a world of `total` events and `agents` agents behind it. */
async function open({ agents = 3, total = 0 } = {}) {
  page = new JSDOM('<div id="app"></div>', { runScripts: "outside-only", pretendToBeVisual: true, url: "http://localhost/" });
  const { window } = page;
  const { document } = window;
  const handlers: Record<string, (data?: unknown) => void> = {};
  const sent: [string, unknown][] = [];
  let log = Array.from({ length: total }, (_, i) => event(i));
  const all = Array.from({ length: agents }, (_, i) => agent(i));
  const relationships = Array.from({ length: agents }, (_, i) => ({ from: "a0", to: `a${i}`, type: "knows", strength: 1 }));
  window.HTMLCanvasElement.prototype.getContext = () => null;
  window.io = () => ({
    on: (name: string, handler: (data?: unknown) => void) => { handlers[name] = handler; },
    emit: (name: string, data: unknown) => { sent.push([name, data]); },
  });
  window.fetch = async (url: string) => {
    const { pathname, searchParams } = new URL(url, "http://localhost");
    const answer = (): unknown => {
      if (pathname === "/api/events") {
        const before = Number(searchParams.get("before") ?? Infinity);
        const type = searchParams.get("type");
        const found = log.filter((e) => e.seq < before && (!type || e.type === type));
        return { events: found.slice(-200).reverse(), total: found.length };
      }
      if (pathname === "/api/agents") return { agents: all };
      if (pathname === "/api/stores") return { stores: { memory: { connected: true, enables: [] }, graph: { connected: true, enables: [] } } };
      if (pathname === "/api/worlds") return { worlds: [{ worldId: "w", status: "running" }], runs: all.map(({ id }) => ({ runId: id, worldId: "w", tick: 1, totalActions: 1, status: "stopped" })) };
      if (pathname.endsWith("/memories")) return { memories: all.map(({ id }) => ({ type: "action", tick: 1, content: id })) };
      if (pathname.endsWith("/relationships")) return { relationships };
      if (pathname === "/api/perception/topics") return { topics: all.map(({ id }) => ({ id, startTick: 1, lastTick: 1 })) };
      if (pathname.startsWith("/api/perception/percepts")) return { percepts: all.map(({ id }) => ({ kind: "speech", via: "hearing", payload: id })) };
      if (pathname === "/api/agents/a0") return { ...agent(0), profile: { name: "Agent 0" } };
      return {};
    };
    return { status: 200, ok: true, json: async () => structuredClone(answer()) };
  };
  window.eval(SCRIPT);

  const snapshot = (over = {}) => handlers["world:snapshot"]!({
    worldId: "w", runId: "r", status: "running", tick: 1, agents: structuredClone(all),
    recentEvents: log.slice(-100), eventCount: log.length, ...over,
  });
  const drawn = () => new Promise((resolve) => { setTimeout(resolve, 60); });
  handlers["connect"]!();
  snapshot();
  await drawn();
  return {
    document, handlers, sent, drawn, snapshot,
    go: async (name: string) => { document.querySelector(`#nav [data-nav=${name}]`).click(); await drawn(); },
    click: async (selector: string, text?: string) => {
      const found = [...document.querySelectorAll(selector)].filter((el: any) => !text || el.textContent.trim() === text);
      (found[0] as any).click();
      await drawn();
    },
    /** The world logs events and Studio sends them, unless they get lost on the way. */
    logs: async (count: number, { lost = false, over = {} } = {}) => {
      const events = Array.from({ length: count }, (_, i) => event(log.length + i));
      log = [...log, ...events];
      if (!lost) handlers["world:update"]!({ worldId: "w", runId: "r", status: "running", tick: 2, activeAgents: 1, totalAgents: all.length, eventCount: log.length, events, statuses: {}, ...over });
      await drawn();
    },
    shown: () => [...document.querySelectorAll("#page .event-agent")].map((el: any) => Number(el.textContent.slice(1))),
    nodes: () => document.querySelectorAll("#page *").length,
  };
}
const down = (from: number, count: number) => Array.from({ length: count }, (_, i) => from - i);

describe("the page of Studio", () => {
  it.each(["agents", "events", "worlds", "perception", "dashboard"])(
    "keeps a bounded number of nodes with 10,000 items: %s", async (name) => {
      const studio = await open({ agents: MANY, total: MANY });
      await studio.go(name);
      if (name === "perception") {
        const input = studio.document.getElementById("perception-agent");
        input.value = "a9999";
        input.dispatchEvent(new page.window.Event("change"));
        await studio.drawn();
      }
      expect(studio.nodes()).toBeGreaterThan(50);
      expect(studio.nodes()).toBeLessThan(2500);
    });

  it("keeps a bounded number of nodes for an agent with 10,000 memories and relationships", async () => {
    const studio = await open({ agents: MANY });
    await studio.go("agents");
    await studio.click("[data-agent-detail=a0]");
    expect(studio.document.querySelectorAll(".memory-item")).toHaveLength(100);
    expect(studio.nodes()).toBeLessThan(1500);
    await studio.click('[data-list="memories"]', "Next");
    expect(studio.document.querySelector(".memory-content").textContent).toBe("a100");
  });

  it("loads older events on demand, without holes while new ones come in", async () => {
    const studio = await open({ total: 1000 });
    await studio.go("events");
    expect(studio.shown()).toEqual(down(999, 100));
    for (let i = 0; i < 4; i++) await studio.click('[data-list="events"]', "Next");
    expect(studio.shown()).toEqual(down(599, 100));

    await studio.logs(50);
    expect(studio.shown()).toEqual(down(599, 100));
    await studio.click('[data-list="events"]', "Next");
    expect(studio.shown()).toEqual(down(499, 100));
    for (let i = 0; i < 6; i++) await studio.click('[data-list="events"]', "Previous");
    expect(studio.shown()[0]).toBe(1049);
  });

  it("asks for the state again after a gap, and takes each event once", async () => {
    const studio = await open({ total: 5 });
    await studio.go("events");
    await studio.logs(2);
    expect(studio.shown()).toEqual(down(6, 7));
    studio.sent.length = 0;

    await studio.logs(3, { lost: true });
    await studio.logs(1);
    expect(studio.sent).toEqual([["request:snapshot", { worldId: "w" }]]);
    studio.snapshot();
    await studio.logs(1);
    expect(studio.shown()).toEqual(down(11, 12));

    studio.sent.length = 0;
    studio.handlers["disconnect"]!();
    await studio.logs(4, { lost: true });
    studio.handlers["connect"]!();
    expect(studio.sent).toEqual([["request:snapshot", { worldId: "w" }]]);
    studio.snapshot();
    await studio.drawn();
    expect(studio.shown()).toEqual(down(15, 16));
  });

  it("shows what an agent did, and at most the start of it", async () => {
    const studio = await open({ total: 1 });
    await studio.go("events");
    await studio.logs(0, { over: { eventCount: 3, events: [
      { ...event(1), payload: { actionId: "x", actionType: "speak", payload: "Water <b>" } },
      { ...event(2), payload: { reason: "y".repeat(500) } },
    ] } });
    const [long, speech] = [...studio.document.querySelectorAll("#page .event-payload")].map((el: any) => el.textContent);
    expect(speech).toBe("speak: Water <b>");
    expect(long).toHaveLength(200);
  });

  it("does not draw again a part that has not changed", async () => {
    const studio = await open({ total: 5 });
    await studio.go("agents");
    const card = studio.document.querySelector("[data-agent-detail]");
    const nav = studio.document.querySelector("#nav [data-nav]");
    await studio.logs(5);
    expect(studio.document.getElementById("status").textContent).toContain("Tick: 2");
    expect(studio.document.querySelector("[data-agent-detail]")).toBe(card);
    expect(studio.document.querySelector("#nav [data-nav]")).toBe(nav);

    await studio.logs(1, { over: { statuses: { a0: "paused" } } });
    expect(studio.document.querySelector("[data-agent-detail]").textContent).toContain("paused");
  });

  it("draws once per frame, however many updates come in", async () => {
    const studio = await open({ total: 5 });
    await studio.go("events");
    const changes = vi.fn();
    new page.window.MutationObserver(changes).observe(studio.document.getElementById("page"), { childList: true });
    await Promise.all(Array.from({ length: 20 }, () => studio.logs(1)));
    expect(studio.shown()).toHaveLength(25);
    expect(changes.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it("keeps what is being typed, and applies the filter to live events", async () => {
    const studio = await open({ total: 5 });
    await studio.go("events");
    const input = studio.document.getElementById("filter-type");
    input.focus();
    input.value = "agent:pau";
    await studio.logs(1);
    const now = studio.document.getElementById("filter-type");
    expect(now.value).toBe("agent:pau");
    expect(studio.document.activeElement).toBe(now);

    now.value = "agent:paused";
    await studio.click("#filter-apply");
    expect(studio.shown()).toEqual([]);
    await studio.logs(2);
    expect(studio.shown()).toEqual([]);
    await studio.logs(0, { over: { eventCount: 9, events: [event(8, "agent:paused")] } });
    expect(studio.shown()).toEqual([8]);
  });

  it("counts the agents that joined after the snapshot, and asks for them once", async () => {
    const studio = await open();
    const answer = page.window.fetch;
    let asked = 0;
    page.window.fetch = async (url: string) => {
      if (url.startsWith("/api/agents?")) asked++;
      return answer(url);
    };
    const total = () => [...studio.document.querySelectorAll(".stat-card")]
      .find((card: any) => card.textContent.includes("Total Agents"))!.querySelector(".stat-value").textContent;
    studio.snapshot({ agents: [] });
    await studio.drawn();
    expect(total()).toBe("0");

    await studio.logs(1);
    await studio.logs(1);
    expect(total()).toBe("3");
    expect(asked).toBe(1);
  });

  it("shows the scenarios and starts the one that is chosen", async () => {
    const studio = await open();
    const { window } = page;
    const answer = window.fetch;
    const started: unknown[] = [];
    window.fetch = async (url: string, options: { method?: string; body?: string } = {}) => {
      if (url === "/api/scenarios") {
        const presets = [{ id: "well", name: "The village well", description: "", agentCount: 5, maxTicks: 6 }];
        return { status: 200, ok: true, json: async () => ({ presets, hasApiKey: true }) };
      }
      if (url === "/api/scenario/start") {
        started.push([options.method, JSON.parse(options.body!)]);
        return { status: 200, ok: true, json: async () => ({ started: true, worldId: "w" }) };
      }
      return answer(url);
    };
    studio.snapshot({ status: "stopped" });

    await studio.go("scenarios");
    expect(studio.document.getElementById("page").textContent).toContain("The village well");
    await studio.click("[data-start-scenario=well]");
    expect(started).toEqual([["POST", { presetId: "well" }]]);
  });

  it("says so when the scenarios cannot be loaded", async () => {
    const studio = await open();
    const answer = page.window.fetch;
    page.window.fetch = async (url: string) => {
      if (url === "/api/scenarios") throw new Error("offline");
      return answer(url);
    };
    await studio.go("scenarios");
    expect(studio.document.getElementById("page").textContent).toContain("No preset scenarios available");
  });
});
