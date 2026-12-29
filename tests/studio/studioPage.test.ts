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
      if (!lost) handlers["world:update"]!({ worldId: "w", runId: "r", status: "running", tick: 2, activeAgents: 1, totalAgents: 1, eventCount: log.length, events, statuses: {}, ...over });
      await drawn();
    },
    shown: () => [...document.querySelectorAll("#page .event-agent")].map((el: any) => Number(el.textContent.slice(1))),
    nodes: () => document.querySelectorAll("#page *").length,
  };
}
/** The report of a run with one agent. */
function reportOf(totalTicks: number, moods: Record<number, string>) {
  const ticks = Array.from({ length: totalTicks + 1 }, (_, tick) => tick);
  const agents = [{
    agentId: "a0", name: "Anna", role: "person", personality: [], actions: {}, totalActions: 0, statusChanges: [],
    moodTrajectory: ticks.filter((tick) => moods[tick]).map((tick) => ({ tick, mood: moods[tick] })),
    energyTrajectory: ticks.map((tick) => ({ tick, energy: 100 - (tick * 100) / totalTicks })),
  }];
  const metrics = { totalSpeaks: 0, ruleViolations: 0, totalTokens: 0, avgLatencyMs: 0, estimatedCost: { amount: 0, currency: "USD" } };
  const summary = { worldId: "w", totalTicks, agentCount: 1, totalActions: 0, durationMs: 0 };
  return { summary, metrics, agents, timeline: [] };
}
function serveReport(report: unknown): void {
  const answer = page.window.fetch;
  page.window.fetch = async (url: string) =>
    url.endsWith("/report/live") ? { status: 200, ok: true, json: async () => ({ runId: "r", report }) } : answer(url);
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
    const card = studio.document.querySelector(".agent-card");
    const nav = studio.document.querySelector("#nav [data-nav]");
    await studio.logs(5);
    expect(studio.document.getElementById("status").textContent).toContain("Tick: 2");
    expect(studio.document.querySelector(".agent-card")).toBe(card);
    expect(studio.document.querySelector("#nav [data-nav]")).toBe(nav);

    await studio.logs(1, { over: { statuses: { a0: "paused" } } });
    expect(studio.document.querySelector(".agent-card").textContent).toContain("paused");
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

  describe("the controls of a world", () => {
    /** Studio with a server that does what it is asked, or refuses. */
    async function controls({ refuses = false } = {}) {
      const studio = await open();
      const answer = page.window.fetch;
      const asked: string[] = [];
      page.window.fetch = async (url: string, options: { method?: string } = {}) => {
        const action = /^\/api\/world\/(\w+)\?/.exec(url)?.[1];
        if (!action) return answer(url);
        asked.push(`${options.method} ${url}`);
        const status = { pause: "paused", resume: "running", stop: "stopped" }[action];
        return refuses
          ? { status: 409, ok: false, json: async () => ({ error: "This run is over.", status: "stopped" }) }
          : { status: 200, ok: true, json: async () => ({ worldId: "w", runId: "r", status }) };
      };
      const buttons = () => [...studio.document.querySelectorAll("#controls button")].map((el: any) => el.textContent.trim());
      const status = () => studio.document.querySelector("#status .status").textContent;
      const press = (name: string) => studio.click("#controls button", name);
      return { ...studio, asked, buttons, status, press };
    }

    it("pause and resume the run on screen, and show what the engine reports", async () => {
      const studio = await controls();
      expect(studio.buttons()).toEqual(["Pause", "Stop"]);
      await studio.press("Pause");
      expect([studio.status(), studio.buttons()]).toEqual(["paused", ["Resume", "Stop"]]);
      await studio.go("scenarios");
      expect(studio.document.getElementById("page").textContent).toContain("A simulation is paused.");
      await studio.press("Resume");
      expect([studio.status(), studio.buttons()]).toEqual(["running", ["Pause", "Stop"]]);
      expect(studio.asked).toEqual(["POST /api/world/pause?runId=r", "POST /api/world/resume?runId=r"]);
    });

    it("ask before they stop a world, and disappear when it is over", async () => {
      const studio = await controls();
      await studio.press("Stop");
      expect(studio.asked).toEqual([]);
      expect(studio.document.getElementById("controls").textContent).toContain("cannot be resumed");
      await studio.press("Cancel");
      expect(studio.buttons()).toEqual(["Pause", "Stop"]);
      await studio.press("Stop");
      await studio.press("Stop world");
      expect(studio.asked).toEqual(["POST /api/world/stop?runId=r"]);
      expect([studio.status(), studio.buttons()]).toEqual(["stopped", []]);
    });

    it("forget the question when another run comes on screen", async () => {
      const studio = await controls();
      await studio.press("Stop");
      studio.snapshot({ runId: "r2" });
      await studio.drawn();
      expect(studio.buttons()).toEqual(["Pause", "Stop"]);
    });

    it("say why a command was refused", async () => {
      const studio = await controls({ refuses: true });
      await studio.press("Pause");
      expect(studio.document.querySelector("#controls [role=alert]").textContent).toBe("This run is over.");
      expect(studio.status()).toBe("stopped");
    });

    it("stay in place while ticks go by, so that a click is not lost and the keyboard keeps its place", async () => {
      const studio = await controls();
      const pause = studio.document.querySelector("#controls button");
      pause.focus();
      await studio.logs(5, { over: { tick: 7 } });
      expect(studio.document.getElementById("status").textContent).toContain("Tick: 7");
      expect(studio.document.querySelector("#controls button")).toBe(pause);
      await studio.press("Pause");
      expect(studio.document.activeElement.textContent).toBe("Resume");
      await studio.press("Stop");
      expect(studio.document.activeElement.textContent).toBe("Cancel");
    });

    it("do not mix up two runs of the same world", async () => {
      const studio = await controls();
      studio.handlers["world:status"]!({ worldId: "w", runId: "another", status: "stopped" });
      await studio.drawn();
      expect(studio.status()).toBe("running");
      studio.handlers["world:status"]!({ worldId: "w", runId: "r", status: "paused" });
      await studio.drawn();
      expect(studio.status()).toBe("paused");
    });
  });

  describe("without a mouse", () => {
    const ACTIONS = { "action:executed": { actionId: "act-1", actionType: "speak", payload: "Hello" } };
    /** Studio with an action to explain and a report, and a keyboard that does what a browser does with native controls. */
    async function keyboard() {
      const clickedInVain: string[] = [];
      const studio = await open({ total: 3 });
      const { window } = page;
      window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => ({ width: 10 }), set: () => true });
      const listen = window.EventTarget.prototype.addEventListener;
      window.EventTarget.prototype.addEventListener = function (type: string, ...rest: unknown[]) {
        if (type === "click" && !this.matches?.("button, a[href], input, select")) clickedInVain.push(this.outerHTML?.slice(0, 80));
        return listen.call(this, type, ...rest);
      };
      serveReport({
        ...reportOf(3, { 0: "calm" }),
        network: { centrality: [], density: [{ tick: 0, value: 0.1 }, { tick: 3, value: 0.4 }], reciprocity: 0, communities: [], homophily: [], relationshipChanges: [], sociogramFinal: { edges: [] } },
        dialogue: { conversationStats: { total: 1, avgTurns: 1 }, voiceGini: 0, responseRate: [], avgMessageChars: [], voiceByAgent: [{ agentId: "a0", speaks: 4 }], speakMatrix: [{ from: "a0", to: "a1", count: 4 }] },
        archetypes: { perAgent: [{ agentId: "a0", archetype: "skeptic", score: 1, rationale: "", subScores: { compliant: 0, skeptic: 1, resistant: 0, apathetic: 0 } }], moodVarianceByTick: [], emotionalContagion: [] },
      });
      const answer = window.fetch;
      window.fetch = async (url: string) => {
        const { pathname } = new URL(url, "http://localhost");
        const found: unknown = {
          "/api/actions/why": {
            agentId: "a0", tick: 1, actionType: "speak", payload: "Hello", read: [], missed: [], rules: [], changedInTick: [], outcome: { tookEffect: true },
            effects: { tools: [], messages: [] }, cost: { models: [], requests: 0, cached: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 },
          },
          "/api/scenarios": { presets: [{ id: "well", name: "The well", description: "", agentCount: 1, maxTicks: 1 }], hasApiKey: true },
          "/api/graph": { nodes: [{ id: "a0", name: "Anna" }, { id: "a1", name: "Bruno" }], relationships: [{ from: "a0", to: "a1", type: "knows", strength: 1 }] },
          "/api/perception/status": { enabled: true, currentTick: 1 },
        }[pathname];
        return found ? { status: 200, ok: true, json: async () => structuredClone(found) } : answer(url);
      };
      const { document } = studio;
      const stops = (): any[] => [...document.querySelectorAll("a[href], button, input, select, [tabindex='0']")].filter((el: any) => !el.disabled);
      const nameOf = (el: any): string => (el.getAttribute("aria-label") ?? el.labels?.[0]?.textContent ?? el.textContent).replace(/\s+/g, " ").trim();
      return {
        ...studio, clickedInVain, stops, nameOf,
        heading: () => document.querySelector("#page h1")?.textContent.trim(),
        /** Tab, from where the focus is to what has this name, then Enter. */
        enter: async (name: string | RegExp) => {
          const all = stops();
          const from = all.findIndex((el) => el.compareDocumentPosition(document.activeElement) & 2 || el === document.activeElement);
          const at = document.activeElement === document.body ? 0 : Math.max(0, from);
          const next = [...all.slice(at), ...all.slice(0, at)].find((el) => (typeof name === "string" ? nameOf(el) === name : name.test(nameOf(el))));
          if (!next) throw new Error(`Nothing to press for ${name}: ${all.map(nameOf).join(" | ")}`);
          next.focus();
          expect(document.activeElement).toBe(next);
          next.click();
          await studio.drawn();
        },
      };
    }
    const PAGES = ["dashboard", "agents", "events", "perception", "graph", "scenarios", "report", "worlds", "setup"];

    it("goes from the menu to an agent, an action and a report", async () => {
      const studio = await keyboard();
      await studio.enter("Agents");
      expect(studio.heading()).toBe("Agents");
      expect(studio.document.activeElement.id).toBe("page");
      await studio.enter("Agent 0");
      expect(studio.heading()).toBe("Agent 0");
      expect(studio.document.activeElement.id).toBe("page");
      await studio.enter(/Back to Agents/);
      expect(studio.heading()).toBe("Agents");

      await studio.enter("Event Log");
      await studio.logs(0, { over: { eventCount: 4, events: [{ ...event(3), agentName: "Anna", payload: ACTIONS["action:executed"] }] } });
      await studio.enter("Why? Anna, speak, T0");
      expect(studio.heading()).toBe("Why did they act?");
      await studio.enter("Back");
      expect(studio.heading()).toBe("Event Log");

      await studio.enter("Report");
      expect(studio.heading()).toBe("Simulation Report");
      await studio.enter("Network");
      expect(studio.document.activeElement.textContent).toBe("Network");
      expect(studio.document.activeElement.getAttribute("aria-pressed")).toBe("true");
      expect(studio.clickedInVain).toEqual([]);
    });

    it("gives every page one title, headings in order, landmarks and a name for each control", async () => {
      const studio = await keyboard();
      const { document } = studio;
      const check = (where: string) => {
        const levels = [...document.querySelectorAll("#page h1, #page h2, #page h3, #page h4")].map((el: any) => Number(el.tagName[1]));
        expect(levels.filter((level) => level === 1), where).toHaveLength(1);
        expect(levels[0], where).toBe(1);
        levels.forEach((level, i) => expect(level - (levels[i - 1] ?? 0), where).toBeLessThanOrEqual(1));
        expect(document.title, where).toBe(`${studio.heading()} - WorldSim Studio`);
        expect(document.getElementById(document.querySelector("main").getAttribute("aria-labelledby")).tagName, where).toBe("H1");
        const unnamed = studio.stops().filter((el) => !studio.nameOf(el));
        expect(unnamed.map((el) => el.outerHTML), where).toEqual([]);
        const names = studio.stops().filter((el) => el.tagName === "BUTTON").map(studio.nameOf);
        expect(names.filter((name, i) => names.indexOf(name) !== i), where).toEqual([]);
        for (const canvas of document.querySelectorAll("canvas")) expect(canvas.getAttribute("aria-label"), where).toBeTruthy();
      };
      for (const name of PAGES) {
        await studio.go(name);
        check(name);
        expect(document.querySelector("#nav [aria-current=page]").textContent.trim(), name).toBe(
          document.querySelector(`#nav [data-nav=${name}]`).textContent.trim());
      }
      await studio.go("report");
      for (const tab of ["overview", "network", "dialogue", "shock", "archetypes", "narrative"]) {
        await studio.click(`[data-report-subtab=${tab}]`);
        check(tab);
      }
      await studio.go("agents");
      await studio.click("[data-agent-detail=a0]");
      check("agent");
      expect(document.querySelectorAll("main, header, nav")).toHaveLength(3);
      expect(document.querySelector("header section").getAttribute("aria-label")).toBe("World");
      expect(studio.clickedInVain).toEqual([]);
    });

    it("keeps the focus while the world goes on", async () => {
      const studio = await keyboard();
      await studio.go("events");
      await studio.logs(0, { over: { eventCount: 4, events: [{ ...event(3), payload: ACTIONS["action:executed"] }] } });
      studio.document.querySelector("[data-why=act-1]").focus();
      await studio.logs(2);
      expect(studio.document.activeElement.getAttribute("data-why")).toBe("act-1");

      studio.document.getElementById("world-selector").focus();
      page.window.fetch = async () => ({ status: 200, ok: true, json: async () => ({ worlds: [{ worldId: "w", status: "stopped" }], runs: [] }) });
      studio.handlers["world:status"]!({ worldId: "w", runId: "r", status: "stopped" });
      await studio.drawn();
      expect(studio.document.getElementById("world-selector").textContent).toContain("stopped");
      expect(studio.document.activeElement.id).toBe("world-selector");
    });

    it("moves the focus to the page when what had it is gone, and never takes it unasked", async () => {
      const studio = await keyboard();
      expect(studio.document.activeElement).toBe(studio.document.body);
      await studio.go("worlds");
      const { document } = studio;
      page.window.fetch = async () => ({ status: 200, ok: true, json: async () => ({ runs: [{ runId: "r", worldId: "w", tick: 1, totalActions: 1, status: "stopped", canBranch: true }], worlds: [{ worldId: "w", status: "stopped" }] }) });
      await studio.click("#worlds-refresh");
      await studio.enter("Branch run r");
      await studio.enter("Cancel");
      expect(document.getElementById("branch-form")).toBeNull();
      expect(document.activeElement.id).toBe("page");
    });

    it("does not show the agent that was open before while another one loads", async () => {
      const studio = await keyboard();
      await studio.go("agents");
      await studio.click("[data-agent-detail=a0]");
      await studio.go("agents");
      const answer = page.window.fetch;
      page.window.fetch = async (url: string) => (url.startsWith("/api/agents/a1") ? new Promise(() => {}) : answer(url));
      await studio.click("[data-agent-detail=a1]");
      expect(studio.heading()).toBe("a1");
    });

    it("opens the menu of a small screen, and closes it after a choice", async () => {
      const studio = await keyboard();
      const toggle = studio.document.getElementById("menu-toggle");
      const open = () => [toggle.getAttribute("aria-expanded"), studio.document.querySelector(".app").classList.contains("menu-open")];
      expect(toggle.getAttribute("aria-controls")).toBe("nav");
      expect(open()).toEqual(["false", false]);
      await studio.enter("Menu");
      expect(open()).toEqual(["true", true]);
      await studio.enter("Report");
      expect(open()).toEqual(["false", false]);
    });
  });

  describe("the charts of the report", () => {
    const WIDTH = 1000;
    const HEIGHT = 280;
    /** What the charts draw on their canvases, in the order of the page: moods, energy, actions. */
    async function report(totalTicks: number, moods: Record<number, string>) {
      const studio = await open();
      const { window } = page;
      const charts: { texts: any[]; cells: any[]; outlines: any[]; points: any[] }[] = [];
      window.Element.prototype.getBoundingClientRect = () => ({ width: WIDTH, height: HEIGHT });
      window.HTMLCanvasElement.prototype.getContext = () => {
        const chart = { texts: [] as any[], cells: [] as any[], outlines: [] as any[], points: [] as any[] };
        charts.push(chart);
        let path: any[] = [];
        return {
          beginPath() { path = []; },
          moveTo(x: number, y: number) { path.push({ x, y }); },
          lineTo(x: number, y: number) { path.push({ x, y }); },
          stroke() { if (this.lineWidth === 1.5) chart.points.push(...path); },
          fillText(text: string, x: number, y: number) { chart.texts.push({ text, x, y }); },
          fillRect(x: number, y: number, w: number, h: number) { chart.cells.push({ x, y, w, h, color: this.fillStyle }); },
          strokeRect(x: number, y: number, w: number, h: number) { chart.outlines.push({ x, y, w, h }); },
          measureText: () => ({ width: 10 }),
        } as any;
      };
      serveReport(reportOf(totalTicks, moods));
      await studio.go("report");
      const [mood, energy] = charts.slice(-3) as [typeof charts[0], typeof charts[0]];
      const under = (cells: any[], tick: number) => {
        const { x } = mood.texts.find((label) => label.text === `T${tick}`);
        return cells.filter((cell) => cell.x <= x && x <= cell.x + cell.w);
      };
      return { mood, energy, under };
    }

    it("draws the mood of each tick, from tick 0, under its own label", async () => {
      const { mood, under } = await report(3, { 0: "happy", 1: "angry", 2: "curious", 3: "Neutral" });
      expect([0, 1, 2, 3].map((tick) => under(mood.cells, tick).map((cell) => cell.color)))
        .toEqual([["#3fb950"], ["#f85149"], ["#bc8cff"], ["#8b949e"]]);
      expect(mood.cells).toHaveLength(4);
    });

    it("does not draw a missing or an unknown mood as a neutral one", async () => {
      const { mood, under } = await report(3, { 0: "neutro", 2: "sospettoso", 3: "arrabbiata" });
      expect([0, 1, 2, 3].map((tick) => under(mood.cells, tick).map((cell) => cell.color)))
        .toEqual([["#8b949e"], [], [], ["#f85149"]]);
      expect([0, 1, 2, 3].map((tick) => under(mood.outlines, tick).length)).toEqual([0, 0, 1, 0]);
    });

    it("keeps every tick of a long run inside the mood chart", async () => {
      const { mood } = await report(600, Object.fromEntries(Array.from({ length: 601 }, (_, tick) => [tick, "calm"])));
      expect(mood.cells).toHaveLength(601);
      expect(mood.cells.every(({ x, w }) => w > 0 && x + w <= WIDTH)).toBe(true);
    });

    it("draws the energy of each tick, from tick 0, above its own label", async () => {
      const { energy } = await report(4, {});
      const at = (text: string) => energy.texts.find((label) => label.text === text);
      expect(energy.points.map(({ x }) => x)).toEqual(["T0", "T1", "T2", "T3", "T4"].map((text) => at(text).x));
      // The labels of the scale are written 3 px below their line.
      expect(energy.points.map(({ y }) => y)).toEqual(["100", "75", "50", "25", "0"].map((text) => at(text).y - 3));
    });
  });
});
