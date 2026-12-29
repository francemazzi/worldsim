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
    shown: () => [...document.querySelectorAll("#page .event-agent")].map((el: any) => Number(/\d+$/.exec(el.textContent)![0])),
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
    await studio.click("[data-agent=a0]");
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
    const [long, speech] = [...studio.document.querySelectorAll("#page .event-text")].map((el: any) => el.textContent.trim());
    expect(speech).toBe("Agent 1 said Water <b>");
    expect(long).toMatch(/^Agent 2 action:executed \{"reason":"y+$/);
    expect(long!.length).toBeLessThan(240);
  });

  describe("the sentences of the events", () => {
    const WORLD = "world";
    it.each<[string, string, unknown, string, string?]>([
      ["speech", "action:executed", { actionId: "x", actionType: "speak", payload: '"Water"' }, "Agent 1 said Water"],
      ["an action without words", "action:executed", { actionId: "x", actionType: "observe", payload: null }, "Agent 1 looked around"],
      ["a tool that a gate allowed", "action:executed", { actionId: "x", actionType: "tool_call", payload: { toolName: "pump", input: {} } }, "Agent 1 used pump"],
      ["tools without their names", "action:executed", { actionId: "x", actionType: "tool_call", payload: { toolResults: [{ name: "Well" }, {}], summary: "It is low" } }, "Agent 1 used 2 tools: It is low"],
      ["a verdict", "action:blocked", { actionId: "x", actionType: "interact", payload: "Take water", verdict: "blocked", reason: "too_much" }, "Agent 1 acted: Take water Verdict: blocked: too much"],
      ["no verdict", "action:undecided", { actionId: "x", actionType: "speak", payload: "Hi", verdict: "undecided", reason: "no verdict for this action" }, "Agent 1 said Hi No verdict"],
      ["who paused an agent", "agent:pause", { requestedBy: "a2", reason: "tired" }, "Agent 1 was paused by Agent 2: tired"],
      ["a lost message", "message:expired", { from: "a0", reason: "too_old" }, "Agent 1 did not read a message from Agent 0: too old"],
      ["an intervention", "intervention:applied", {
        interventionId: "tax", tick: 1, cause: "mayor", publicEvent: { text: "Pay", recipients: ["a0"], cancelled: false }, privateMessage: { recipients: ["a0", "a1"], unreachable: [] },
        entityState: [{ entityId: "well", before: { level: 9 }, after: { level: 4, open: false } }], rulesPatch: { added: ["r1"], removed: ["r2", "r3"] },
      }, "Intervention tax by mayor: 1 agent was told Pay; a private message went to Agent 0, Agent 1; well changed: level from 9 to 4, open from nothing to false; new rule: r1; rules removed: r2, r3", WORLD],
      ["an agent that Studio does not know", "agent:error", { error: "<b>no</b>" }, "stranger could not finish the turn: <b>no</b>", "stranger"],
      ["a kind that has no sentence", "constructor", { a: 1 }, 'Agent 1 constructor {"a":1}'],
      ["a payload that is missing", "agent:resumed", undefined, "Agent 1 agent:resumed"],
    ])("say %s", async (_name, type, payload, expected, agentId = "a1") => {
      const studio = await open();
      await studio.go("events");
      await studio.logs(0, { over: { eventCount: 1, events: [{ ...event(0, type), agentId, payload }] } });
      expect(studio.document.querySelector("#page .event-text").textContent.replace(/\s+/g, " ").trim()).toBe(expected);
      expect(studio.document.querySelector("#page .event-type").textContent).toBe(type);
    });

    it("tell apart two agents with the same name", async () => {
      const studio = await open({ total: 3 });
      studio.snapshot({ agents: [{ ...agent(0), name: "Anna" }, { ...agent(1), name: "Anna" }, { ...agent(2), name: "Bruno" }] });
      await studio.go("events");
      expect([...studio.document.querySelectorAll("#page .event-agent")].map((el: any) => el.textContent)).toEqual(["Bruno", "Anna (a1)", "Anna (a0)"]);
    });
  });

  describe("the first page", () => {
    const start = { id: "start", tick: 1, interventions: [] };
    const tax = { id: "4", tick: 4, interventions: [{ interventionId: "tax", tick: 4, publicEvent: { text: "Pay", recipients: ["a0", "a1"], cancelled: false } }] };
    const change = (id: string, before: [string, number], now: [string, number]) =>
      ({ id, name: id, before: { mood: before[0], energy: before[1] }, now: { mood: now[0], energy: now[1] } });
    /** Studio with an answer for each moment that is asked for. */
    async function first(answers: Record<string, unknown>) {
      const studio = await open({ total: 20 });
      const answer = page.window.fetch;
      const asked: string[] = [];
      page.window.fetch = async (url: string) => {
        const { pathname, searchParams } = new URL(url, "http://localhost");
        if (pathname !== "/api/changes") return answer(url);
        const since = searchParams.get("since") ?? "";
        asked.push(since);
        return { status: 200, ok: true, json: async () => structuredClone(answers[since] ?? { error: "Unknown moment" }) };
      };
      await studio.go("agents");
      await studio.go("dashboard");
      const text = (selector: string) => studio.document.querySelector(selector).textContent.replace(/\s+/g, " ").trim();
      const choose = async (moment: string) => {
        const select = studio.document.getElementById("changes-since");
        select.value = moment;
        select.dispatchEvent(new page.window.Event("change"));
        await studio.drawn();
      };
      return { ...studio, asked, text, choose };
    }
    const latest = { moments: [start, tax], since: "4", changed: 2, moods: 1, total: 3, agents: [change("a1", ["calm", 80], ["angry", 60]), change("a0", ["calm", 50], ["calm", 40])] };

    it("says what is happening, who changed and after which intervention", async () => {
      const studio = await first({ "": latest });
      expect(studio.text(".now")).toBe("w is running, at tick 1.");
      expect(studio.text(".intervention")).toBe("Intervention tax: 2 agents were told Pay");
      expect(studio.text("#changes")).toContain("not necessarily because of it");
      expect(studio.text("#changes")).toContain("1 of 3 agents has another mood, 1 more changed only in energy.");
      const rows = [...studio.document.querySelectorAll(".change-row")].map((row: any) => row.textContent.replace(/\s+/g, " ").trim());
      expect(rows).toEqual(["Agent 1 calm → angry energy 80 → 60", "Agent 0 still calm energy 50 → 40"]);
      expect(studio.document.querySelectorAll("#happening .event-row")).toHaveLength(8);
    });

    it("compares with another moment, and goes back to the latest when that one is gone", async () => {
      const answers: Record<string, unknown> = { "": latest, start: { ...latest, since: "start", changed: 0, moods: 0, agents: [] } };
      const studio = await first(answers);
      await studio.choose("start");
      expect(studio.text("#changes")).toContain("Nobody has changed since.");
      delete answers["start"];
      await studio.go("dashboard");
      expect(studio.text(".intervention")).toContain("tax");
      expect(studio.asked.slice(-3)).toEqual(["start", "start", ""]);
    });

    it("says so when there is nothing to compare, and when there is no world", async () => {
      const studio = await first({ "": { moments: [], since: null, agents: [], changed: 0, moods: 0, total: 3 } });
      expect(studio.text("#changes")).toContain("nothing to compare");
      page.window.close();
      page = new JSDOM('<div id="app"></div>', { runScripts: "outside-only", pretendToBeVisual: true, url: "http://localhost/" });
      page.window.io = () => ({ on: () => {}, emit: () => {} });
      page.window.fetch = async () => ({ status: 200, ok: true, json: async () => ({ stores: {} }) });
      page.window.eval(SCRIPT);
      await new Promise((resolve) => { setTimeout(resolve, 60); });
      expect(page.window.document.querySelector(".now").textContent).toBe("There is no world yet.");
      expect(page.window.document.getElementById("changes")).toBeNull();
      page.window.document.querySelector("#page [data-nav=scenarios]").click();
      await new Promise((resolve) => { setTimeout(resolve, 60); });
      expect(page.window.document.querySelector("h1").textContent).toBe("Scenarios");
    });
  });

  describe("the panel beside the page", () => {
    it("opens over any page and leaves its rows where they are", async () => {
      const studio = await open({ total: 1000 });
      await studio.go("events");
      studio.snapshot({ agents: [agent(850)] });
      await studio.click('[data-list="events"]', "Next");
      const rows = studio.shown();
      await studio.click("#page [data-agent=a850]");
      expect(studio.document.getElementById("panel-title").textContent).toBe("Agent 850");
      expect(studio.shown()).toEqual(rows);
      page.window.history.back();
      await studio.drawn();
      expect(studio.document.getElementById("panel").hidden).toBe(true);
      expect(studio.shown()).toEqual(rows);
      expect(studio.document.activeElement.getAttribute("data-agent")).toBe("a850");
    });

    it("goes back through what was open in it, and closes with the page", async () => {
      const studio = await open();
      const title = () => studio.document.getElementById("panel-title")?.textContent;
      await studio.go("agents");
      await studio.click("#page [data-agent=a0]");
      expect(studio.document.getElementById("panel-back")).toBeNull();
      await studio.click("#panel [data-agent=a2]");
      expect(title()).toBe("Agent 2");
      await studio.click("#panel-back");
      expect([title(), studio.document.getElementById("panel-back")]).toEqual(["Agent 0", null]);
      await studio.go("events");
      expect(title()).toBeUndefined();
    });

    it("follows the agent while the world goes on", async () => {
      const studio = await open();
      await studio.go("agents");
      await studio.click("#page [data-agent=a0]");
      const answer = page.window.fetch;
      page.window.fetch = async (url: string) => (new URL(url, "http://localhost").pathname === "/api/agents/a0"
        ? { status: 200, ok: true, json: async () => ({ ...agent(0), state: { mood: "furious", energy: 1, goals: [] } }) } : answer(url));
      await studio.logs(1);
      await expect.poll(() => studio.document.getElementById("panel").textContent, { timeout: 2000 }).toContain("furious");
    });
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
      expect(studio.heading()).toBe("Agents");
      expect(studio.document.getElementById("panel-title").textContent).toBe("Agent 0");
      expect(studio.document.activeElement.id).toBe("panel");
      await studio.enter("Close the panel");
      expect(studio.document.activeElement.textContent).toBe("Agent 0");

      await studio.enter("Event Log");
      await studio.logs(0, { over: { eventCount: 4, events: [{ ...event(3), agentId: "a1", payload: ACTIONS["action:executed"] }] } });
      await studio.enter("Why? Agent 1, speak, T0");
      expect(studio.document.getElementById("panel-title").textContent).toBe("Why did they act?");
      expect(studio.heading()).toBe("Event Log");
      studio.document.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await studio.drawn();
      expect(studio.document.getElementById("panel").hidden).toBe(true);
      expect(studio.document.activeElement.getAttribute("data-why")).toBe("act-1");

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
        // The same agent can be on the page and in the panel, and both open it.
        const agents = new Set<string>();
        const again = (el: any) => el.dataset.agent && (agents.has(el.dataset.agent) || !agents.add(el.dataset.agent));
        const names = studio.stops().filter((el) => el.tagName === "BUTTON" && !again(el)).map(studio.nameOf);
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
      await studio.click("[data-agent=a0]");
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
      await studio.click("[data-agent=a0]");
      await studio.go("agents");
      const answer = page.window.fetch;
      page.window.fetch = async (url: string) => (url.startsWith("/api/agents/a1") ? new Promise(() => {}) : answer(url));
      await studio.click("[data-agent=a1]");
      expect(studio.document.getElementById("panel").textContent.replace(/\s+/g, " ").trim()).toBe("Agent 1 Close Loading...");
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

  describe("the charts", () => {
    const WIDTH = 1000;
    const HEIGHT = 280;
    const TEN = Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, name: `Agent ${i}` }));
    /** Every chart has something to draw. Of the agents, each has its own energy: 90, 80, ... */
    function fullReport(agents = TEN, totalTicks = 4) {
      const one = reportOf(totalTicks, { 0: "calm", 2: "angry" });
      return {
        ...one,
        agents: agents.map(({ id, name }, i) => ({
          ...one.agents[0]!, agentId: id, name, actions: { speak: 2, observe: 1, tool_call: 1 }, totalActions: 4,
          energyTrajectory: Array.from({ length: totalTicks + 1 }, (_, tick) => ({ tick, energy: 90 - (i % 10) * 10 })),
        })),
        network: { centrality: [], density: [{ tick: 0, value: 0.1 }, { tick: 4, value: 0.4 }], reciprocity: 0, communities: [], homophily: [], relationshipChanges: [], sociogramFinal: { edges: [] } },
        dialogue: { conversationStats: { total: 1, avgTurns: 1 }, voiceGini: 0, responseRate: [], avgMessageChars: [], voiceByAgent: [{ agentId: "a0", speaks: 4 }, { agentId: "a1", speaks: 1 }], speakMatrix: [{ from: "a0", to: "*", count: 12 }, { from: "a1", to: "a0", count: 1 }] },
        archetypes: { perAgent: [{ agentId: "a0", archetype: "skeptic", score: 1, rationale: "", subScores: { compliant: 0, skeptic: 1, resistant: 0, apathetic: 0 } }], moodVarianceByTick: [{ tick: 1, variance: 0.25 }], emotionalContagion: [{ tick: 0, correlationNeighbors: 0.5 }, { tick: 1, correlationNeighbors: -0.5 }] },
      };
    }

    /** Studio with canvases that remember what is drawn on them. A letter is 6 px wide. */
    async function charts(report: unknown, { density = 1 } = {}) {
      const studio = await open();
      const { window } = page;
      window.devicePixelRatio = density;
      window.Element.prototype.getBoundingClientRect = () => ({ width: WIDTH, height: HEIGHT, left: 0, top: 0 });
      window.HTMLCanvasElement.prototype.getContext = function () {
        const drawn = { texts: [] as any[], cells: [] as any[], outlines: [] as any[], lines: [] as any[], scale: [] as number[] };
        this.drawn = drawn;
        let path: any[] = [];
        const known: Record<string, unknown> = {
          beginPath: () => { path = []; },
          moveTo: (x: number, y: number) => { path.push({ x, y }); },
          lineTo: (x: number, y: number) => { path.push({ x, y }); },
          stroke: () => { drawn.lines.push({ points: path, color: known["strokeStyle"], width: known["lineWidth"] }); },
          fillText: (text: string, x: number, y: number) => { drawn.texts.push({ text, x, y, color: known["fillStyle"] }); },
          fillRect: (x: number, y: number, w: number, h: number) => { drawn.cells.push({ x, y, w, h, color: known["fillStyle"] }); },
          strokeRect: (x: number, y: number, w: number, h: number) => { drawn.outlines.push({ x, y, w, h }); },
          clearRect: () => { drawn.texts.length = drawn.cells.length = drawn.lines.length = 0; },
          measureText: (text: string) => ({ width: text.length * 6 }),
          scale: (x: number, y: number) => { drawn.scale.push(x, y); },
        };
        return new Proxy(known, { get: (all, name: string) => all[name] ?? (() => {}) });
      };
      serveReport(report);
      await studio.go("report");
      const { document } = studio;
      const canvas = (id: string) => document.querySelector(`#${id} canvas`);
      return {
        ...studio, canvas,
        section: (name: string) => studio.click(`[data-report-subtab=${name}]`),
        drawn: (id: string) => canvas(id).drawn,
        /** What it says about a place of a chart. */
        at: (id: string, x: number, y: number, type = "pointermove"): string[] | null => {
          canvas(id).dispatchEvent(new window.MouseEvent(type, { clientX: x, clientY: y, bubbles: true }));
          const tip = document.getElementById("tip");
          return tip && [...tip.children].map((line: any) => line.textContent);
        },
        values: async (id: string) => {
          const button = document.querySelector(`[data-values=${id}]`);
          if (button.getAttribute("aria-expanded") === "false") await studio.click(`[data-values=${id}]`);
          const table = document.querySelector(`[data-values=${id}] ~ .values-table table`);
          return [...table.rows].map((row: any) => [...row.cells].map((cell: any) => cell.textContent));
        },
      };
    }

    /** The mood chart and what is drawn under the label of a tick. */
    async function moods(totalTicks: number, words: Record<number, string>) {
      const studio = await charts(reportOf(totalTicks, words));
      const mood = studio.drawn("mood-heatmap");
      const under = (cells: any[], tick: number) => {
        const { x } = mood.texts.find((label: any) => label.text === `T${tick}`);
        return cells.filter((cell) => cell.x <= x && x <= cell.x + cell.w);
      };
      return { ...studio, mood, under };
    }
    const colorIn = (html: string, name: string) => new RegExp(`background:(#\\w+)"></span>${name}<`).exec(html)?.[1];

    it("draws the mood of each tick, from tick 0, under its own label and in the colour of the legend", async () => {
      const { mood, under, document } = await moods(4, { 0: "happy", 1: "angry", 2: "curious", 3: "Hopeful", 4: "worried" });
      const legend = document.querySelector("#page .legend").innerHTML;
      const names = ["Very pleasant", "Very unpleasant", "Neutral", "Pleasant", "Unpleasant"];
      expect([0, 1, 2, 3, 4].map((tick) => under(mood.cells, tick).map((cell) => cell.color))).toEqual(names.map((name) => [colorIn(legend, name)]));
      expect(new Set(mood.cells.map((cell: any) => cell.color)).size).toBe(5);
      expect(mood.texts.map((label: any) => label.text)).toEqual(expect.arrayContaining(["happy", "angry", "curious", "Hopeful", "worried"]));
    });

    it("does not draw a missing or an unknown mood as a neutral one", async () => {
      const { mood, under, at } = await moods(3, { 0: "neutro", 2: "sospettoso", 3: "arrabbiata" });
      expect([0, 1, 2, 3].map((tick) => under(mood.cells, tick).length)).toEqual([1, 0, 0, 1]);
      expect([0, 1, 2, 3].map((tick) => under(mood.outlines, tick).length)).toEqual([0, 0, 1, 0]);
      const x = (tick: number) => mood.texts.find((label: any) => label.text === `T${tick}`).x;
      expect(at("mood-heatmap", x(1), 40)).toEqual(["Anna, tick 1", "No mood recorded"]);
      expect(at("mood-heatmap", x(2), 40)).toEqual(["Anna, tick 2", "sospettoso"]);
    });

    it("keeps every tick of a long run inside the mood chart", async () => {
      const { mood } = await moods(600, Object.fromEntries(Array.from({ length: 601 }, (_, tick) => [tick, "calm"])));
      expect(mood.cells).toHaveLength(601);
      expect(mood.cells.every(({ x, w }: any) => w > 0 && x + w <= WIDTH)).toBe(true);
    });

    it("draws the energy of each tick, from tick 0, above its own label", async () => {
      const studio = await charts(reportOf(4, {}));
      const { texts, lines } = studio.drawn("energy-chart");
      const at = (text: string) => texts.find((label: any) => label.text === text);
      const { points } = lines.find((one: any) => one.points.length === 5);
      expect(points.map(({ x }: any) => x)).toEqual(["T0", "T1", "T2", "T3", "T4"].map((text) => at(text).x));
      // The labels of the scale are written 3 px below their line.
      expect(points.map(({ y }: any) => y)).toEqual(["100", "75", "50", "25", "0"].map((text) => at(text).y - 3));
    });

    it("all have a legend, and say their values under the pointer and in a table", async () => {
      const studio = await charts(fullReport());
      const { document } = studio;
      const found: Record<string, unknown> = {};
      const read = async (chart: string, id: string, x: number, y: number) => {
        const card = document.getElementById(chart).closest(".card");
        expect(card.querySelector(".legend").textContent.trim(), chart).not.toBe("");
        const rows = await studio.values(id);
        found[id] = { at: studio.at(chart, x, y), head: rows[0], first: rows[1], rows: rows.length - 1 };
      };
      await read("mood-heatmap", "mood", 130, 60);
      await read("energy-chart", "energy", 52, 20);
      await read("action-bars", "actions", 130, 15);
      await studio.section("network");
      await read("density-chart", "density", 950, 100);
      await studio.section("dialogue");
      await read("voice-chart", "voice", 150, 15);
      await read("speak-heatmap", "speakers", 140, 90);
      await studio.section("archetypes");
      await read("moodVariance-chart", "moodVariance", 500, 100);
      await read("contagion-chart", "contagion", 60, 100);
      const names = TEN.map(({ name }) => name);
      expect(found).toEqual({
        mood: { at: ["Agent 1, tick 0", "calm"], head: ["Tick", ...names], first: ["T0", ...names.map(() => "calm")], rows: 5 },
        energy: { at: ["Tick 0", "Agent 0: 90"], head: ["Tick", ...names], first: ["T0", "90", "80", "70", "60", "50", "40", "30", "20", "10", "0"], rows: 5 },
        actions: {
          at: ["Agent 0: 4 actions", "speak: 2", "observe: 1", "interact: 0", "tool call: 1", "finish: 0"],
          head: ["Agent", "speak", "observe", "interact", "tool call", "finish", "total"], first: ["Agent 0", "2", "1", "0", "1", "0", "4"], rows: 10,
        },
        density: { at: ["Tick 4", "Density: 40.0%"], head: ["Tick", "Density"], first: ["T0", "10.0%"], rows: 2 },
        voice: { at: ["a0", "4 messages"], head: ["Agent", "Messages"], first: ["a0", "4"], rows: 2 },
        speakers: { at: ["a0 to everyone", "12 messages"], head: ["From", "To", "Messages"], first: ["a0", "everyone", "12"], rows: 2 },
        moodVariance: { at: ["Tick 1", "Variance: 0.25"], head: ["Tick", "Variance"], first: ["T1", "0.25"], rows: 1 },
        contagion: { at: ["Tick 0", "Correlation r: 0.50"], head: ["Tick", "Correlation r"], first: ["T0", "0.50"], rows: 2 },
      });
    });

    it("say nothing any more once the pointer leaves, Escape is pressed or the page changes", async () => {
      const studio = await charts(fullReport());
      const { document } = studio;
      const shown = () => studio.at("mood-heatmap", 130, 60) !== null && document.querySelectorAll(".chart-mark").length === 1;
      const gone = () => !document.getElementById("tip") && !document.querySelector(".chart-mark");
      expect(shown()).toBe(true);
      studio.at("mood-heatmap", 0, 0, "pointerleave");
      expect(gone()).toBe(true);
      expect(shown()).toBe(true);
      document.body.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      expect(gone()).toBe(true);
      expect(shown()).toBe(true);
      await studio.go("agents");
      expect(gone()).toBe(true);
    });

    it("follow up to three of many agents, each always in the same colour", async () => {
      const studio = await charts(fullReport());
      const lines = () => studio.drawn("energy-chart").lines.filter((one: any) => one.points.length === 5);
      const thick = () => Object.fromEntries(lines().filter((one: any) => one.width > 2).map((one: any) => [Math.round(one.points[0].y), one.color]));
      const follow = (i: number) => studio.click(`[data-follow=a${i}]`);
      const followed = () => [...studio.document.querySelectorAll("[data-follow][aria-pressed=true]")].map((el: any) => el.textContent.trim());
      expect(lines()).toHaveLength(10);
      expect(new Set(lines().map((one: any) => one.color)).size).toBe(1);

      await follow(3);
      const [[y, color]] = Object.entries(thick()) as [[string, string]];
      expect(followed()).toEqual(["Agent 3"]);
      expect(lines().at(-1).color).toBe(color);
      expect(new Set(lines().map((one: any) => one.color)).size).toBe(2);
      expect(studio.drawn("energy-chart").texts.map((label: any) => label.text)).toContain("Agent 3");
      expect(studio.at("energy-chart", 52, 20)).toEqual(["Tick 0", "Agent 0: 90", "Agent 3: 60"]);

      await follow(5);
      await follow(7);
      expect(thick()[y]).toBe(color);
      expect(new Set(Object.values(thick())).size).toBe(3);
      const before = thick();
      await follow(3);
      await follow(9);
      expect(followed()).toEqual(["Agent 5", "Agent 7", "Agent 9"]);
      expect(thick()).toMatchObject(Object.fromEntries(Object.entries(before).filter(([at]) => at !== y)));
      await follow(1);
      expect(followed()).toEqual(["Agent 1", "Agent 7", "Agent 9"]);
      expect(new Set(Object.values(thick())).size).toBe(3);
    });

    it("give a few agents a colour each, without a choice", async () => {
      const studio = await charts(fullReport(TEN.slice(0, 3)));
      expect(studio.document.querySelector("[data-follow]")).toBeNull();
      const colors = studio.drawn("energy-chart").lines.filter((one: any) => one.points.length === 5).map((one: any) => one.color);
      expect(new Set(colors).size).toBe(3);
      expect(["Agent 0", "Agent 1", "Agent 2"].map((name) => colorIn(studio.document.getElementById("page").innerHTML, name))).toEqual(colors);
    });

    it("keep a table open, and bounded with many agents and ticks", async () => {
      const agents = Array.from({ length: 1000 }, (_, i) => ({ id: `a${i}`, name: `Agent ${i}` }));
      const studio = await charts(fullReport(agents, 500));
      const rows = await studio.values("mood");
      expect([rows.length, rows[0]!.length]).toEqual([101, 11]);
      await studio.click('[data-list="moodAgents"]', "Next");
      expect((await studio.values("mood"))[0]![1]).toBe("Agent 10");
      await studio.click('[data-list="moodValues"]', "Next");
      expect((await studio.values("mood"))[1]![0]).toBe("T100");
      expect(studio.nodes()).toBeLessThan(5000);
      await studio.click("[data-values=mood]");
      expect(studio.document.querySelector(".values-table")).toBeNull();
    });

    it.each([1, 2, 3])("have as many dots as the screen: %d for each pixel", async (density) => {
      const studio = await charts(fullReport(), { density });
      const canvas = studio.canvas("energy-chart");
      expect([canvas.width, canvas.height, canvas.style.width, canvas.style.height]).toEqual([WIDTH * density, HEIGHT * density, "1000px", "280px"]);
      expect(canvas.drawn.scale).toEqual([density, density]);
    });

    describe("of relationships", () => {
      const clash = (a: any, b: any) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      async function graph(relationships: unknown[]) {
        const studio = await charts(fullReport());
        const answer = page.window.fetch;
        const nodes = TEN.map((n) => ({ ...n, role: n.id === "a9" ? "control" : "person", status: "running" }));
        page.window.fetch = async (url: string) =>
          url.startsWith("/api/graph") ? { status: 200, ok: true, json: async () => ({ nodes, relationships }) } : answer(url);
        // It comes to rest at once.
        page.window.requestAnimationFrame = (run: () => void) => setTimeout(run, 0);
        await studio.go("graph");
        await vi.waitFor(() => expect(studio.drawn("graph-canvas").texts.length).toBeGreaterThan(TEN.length), 5000);
        const placeOf = (name: string) => {
          const label = studio.drawn("graph-canvas").texts.find(({ text }: any) => text === name);
          return [label.x, label.y - 32] as const;
        };
        /** The names of the relationships, each with the ground that it is written on. */
        const names = () => {
          const { texts, cells } = studio.drawn("graph-canvas");
          return texts.filter(({ text }: any) => !text.startsWith("Agent")).map((label: any) => ({
            ...label, ...cells.find((cell: any) => cell.x < label.x && label.x < cell.x + cell.w && cell.y < label.y && label.y < cell.y + cell.h),
          }));
        };
        return { ...studio, placeOf, names };
      }
      const everyone = TEN.flatMap((a) => TEN.filter((b) => b !== a).map((b) => ({ from: a.id, to: b.id, type: "friend", strength: 0.5 })));

      it("write no name over another one or over an agent", async () => {
        const studio = await graph(everyone);
        const names = studio.names();
        expect(names.length).toBeGreaterThan(3);
        names.forEach((a: any, i: number) => {
          expect(a.w).toBeGreaterThan(a.text.length * 6);
          for (const b of names.slice(i + 1)) expect(clash(a, b), `${a.text}, ${b.text}`).toBe(false);
          for (const { name } of TEN) {
            const [x, y] = studio.placeOf(name);
            expect(clash(a, { x: x - 18, y: y - 18, w: 36, h: 36 }), `${a.text}, ${name}`).toBe(false);
          }
        });
      });

      it("draw one line for two agents, and say what each feels", async () => {
        const studio = await graph([
          { from: "a0", to: "a1", type: "trusts", strength: 0.9 },
          { from: "a1", to: "a0", type: "fears", strength: 0.2 },
          { from: "a2", to: "a3", type: "knows", strength: 0.5 },
        ]);
        expect(studio.drawn("graph-canvas").lines.filter((one: any) => one.points.length === 2)).toHaveLength(2);
        expect(studio.names().map(({ text }: any) => text).sort()).toEqual(["knows", "trusts, fears"]);
        expect(studio.document.querySelector("#page .legend").textContent).toContain("control agent");
        const says = ["Agent 0 to Agent 1: trusts, 0.90", "Agent 1 to Agent 0: fears, 0.20"];
        const [[ax, ay], [bx, by]] = [studio.placeOf("Agent 0"), studio.placeOf("Agent 1")];
        expect(studio.at("graph-canvas", (ax + bx) / 2, (ay + by) / 2)).toEqual(["Agent 0 and Agent 1", ...says]);
        expect(studio.at("graph-canvas", ax, ay)).toEqual(["Agent 0, running", ...says]);
        // Only what is about it has a name.
        expect(studio.names().map(({ text }: any) => text)).toEqual(["trusts, fears"]);
        studio.at("graph-canvas", 0, 0, "pointerleave");
        expect(studio.names()).toHaveLength(2);
        expect(await studio.values("graph")).toEqual([
          ["From", "To", "Relationship", "Strength"],
          ["Agent 0", "Agent 1", "trusts", "0.90"], ["Agent 1", "Agent 0", "fears", "0.20"], ["Agent 2", "Agent 3", "knows", "0.50"],
        ]);
      });
    });
  });
});
