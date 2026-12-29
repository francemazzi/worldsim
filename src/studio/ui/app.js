/* WorldSim Studio — Vanilla JS SPA */
/* global io */

(function () {
  "use strict";

  // ── State ──────────────────────────────────────────────────────────
  const state = {
    page: "dashboard",
    /** What is open beside the page: an agent or the reasons of an action, and what was there before it. */
    panel: null,
    world: null,
    agents: [],
    /** Newest first, a stretch of the log without holes. */
    events: [],
    /** Whether the server has events older than these. */
    moreEvents: false,
    /** For each long list, the first row on screen. */
    firstRow: {},
    capabilities: null,
    connected: false,
    needsToken: false,
    // Graph data
    graph: null,
    // Report data
    report: null,
    // Scenario data
    scenarios: null,
    scenarioStarting: false,
    worlds: [],
    selectedWorldId: "",
    /** A run that was asked for by its id. Without one, the latest run of the world. */
    selectedRunId: "",
    /** What was asked for is not in Studio, so another run is on screen. */
    lost: false,
    /** Only small screens hide the menu. */
    menuOpen: false,
    // About the run with this id: whether to ask before stopping it, and what went wrong
    control: { runId: null, confirming: false, error: null, sending: false },
    worldRuns: [],
    compare: null,
    selectedCompareRuns: [],
    compareMetric: "actions",
    compareError: null,
    // The form for a branch: which run, what changes, what went wrong
    branch: null,
    // Why an action happened
    why: { actionId: null, answer: null, error: null },
    topics: null,
    topicsLoading: false,
    narrative: null,
    narrativeLoading: false,
    reportSubTab: "overview",
    reportRunId: null,
    /** The charts with their values open, and the agents that the energy chart follows, each with its colour. */
    openValues: [],
    followed: [],
    tuningAgents: [],
    /** Who changed, and since which moment. Without one, since the latest intervention. */
    changes: null,
    changesSince: "",
    // Filters
    eventTypeFilter: "",
    eventAgentFilter: "",
    // Perception layer (realistic-simulation primitives)
    perception: {
      status: null,
      stimuli: [],
      topics: [],
      agentId: "",
      percepts: [],
      needs: [],
      tick: null,
      loading: false,
      error: null,
    },
  };

  // ── Access token ───────────────────────────────────────────────────
  // Needed only when Studio runs with a token. It can arrive in the address as #token=..., a part
  // the browser never sends to the server, or be typed in the form.
  const TOKEN_KEY = "worldsim-studio-token";
  function takeToken() {
    const address = new URLSearchParams(location.hash.slice(1));
    const given = address.get("token");
    if (!given) return false;
    sessionStorage.setItem(TOKEN_KEY, given);
    address.delete("token");
    history.replaceState(history.state, "", urlOf(String(address)));
    return true;
  }
  takeToken();
  const token = sessionStorage.getItem(TOKEN_KEY);

  async function authFetch(url, options = {}) {
    const headers = { ...options.headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    const res = await fetch(url, { ...options, headers });
    if (res.status === 401) askForToken();
    return res;
  }

  function askForToken() {
    if (state.needsToken) return;
    state.needsToken = true;
    render();
  }

  /** A provider may not report what it used: the total is then a minimum, or unknown. */
  function formatTokens(total, usage) {
    if (!usage?.unknownUsageRequests) return total ?? 0;
    return usage.unknownUsageRequests === usage.physicalRequests ? "unknown" : `≥ ${total}`;
  }

  function renderTokenForm() {
    return `
      <main style="max-width:360px;margin:15vh auto;padding:0 16px">
        <h1 class="section-title" id="page-title">WorldSim Studio</h1>
        <div class="section-subtitle">${token ? "This token was not accepted." : "This Studio is protected by a token."}</div>
        <input class="filter-input" type="password" id="token-input" aria-label="Access token" placeholder="Access token" autocomplete="off" style="width:100%;margin:12px 0">
        <button class="btn btn-primary" id="token-submit">Open Studio</button>
      </main>
    `;
  }

  function attachTokenForm() {
    const input = document.getElementById("token-input");
    const submit = () => {
      if (!input.value) return;
      sessionStorage.setItem(TOKEN_KEY, input.value);
      location.reload();
    };
    document.getElementById("token-submit").addEventListener("click", submit);
    input.addEventListener("keydown", (event) => { if (event.key === "Enter") submit(); });
    input.focus();
  }

  // ── Address ────────────────────────────────────────────────────────
  // It says what is on screen, so that a page can be reloaded, copied and gone back to. All of it comes
  // after the #, as the token does: the browser does not send that part to the server.
  const PAGES = ["agents", "events", "perception", "graph", "scenarios", "report", "worlds", "conversations", "search", "setup"];
  const REPORT_SECTIONS = ["overview", "network", "dialogue", "shock", "archetypes", "narrative"];

  function urlOf(address) {
    return location.pathname + location.search + (address ? `#${address}` : "");
  }

  function addressOfPage() {
    const { page, panel } = state;
    const parts = {
      page: page !== "dashboard" && page,
      agent: page === "perception" ? state.perception.agentId : panel?.kind === "agent" && panel.id,
      action: panel?.kind === "why" && panel.id,
      section: page === "report" && state.reportSubTab !== "overview" && state.reportSubTab,
      world: state.selectedWorldId,
      run: state.selectedRunId || state.world?.runId,
    };
    return String(new URLSearchParams(Object.entries(parts).filter(([, value]) => value)));
  }

  /** `step` is for what the user opened: the back button returns to what was there before. */
  function writeAddress({ step = false } = {}) {
    const address = addressOfPage();
    if (address === String(new URLSearchParams(location.hash.slice(1)))) return;
    if (step) history.pushState({ step }, "", urlOf(address));
    else history.replaceState(history.state, "", urlOf(address));
  }

  /** Puts the page of the address in the state, and gives the run to change to, if it is another one. */
  function readAddress() {
    const address = new URLSearchParams(location.hash.slice(1));
    const [page, agent, action, section, worldId, runId] = ["page", "agent", "action", "section", "world", "run"].map((name) => address.get(name) ?? "");
    state.page = PAGES.includes(page) ? page : "dashboard";
    // The reasons of an action were a page once.
    if (page === "why") state.page = "events";
    state.panel = null;
    if (page === "perception") state.perception.agentId = agent;
    else if (agent) state.panel = panelOf("agent", agent);
    else if (action) state.panel = panelOf("why", action);
    if (page === "report") state.reportSubTab = REPORT_SECTIONS.includes(section) ? section : "overview";
    const onScreen = runId ? runId === state.world?.runId : !worldId || worldId === state.selectedWorldId;
    return onScreen ? null : { worldId, runId };
  }

  // ── Long lists ─────────────────────────────────────────────────────
  // Only one page of a list is in the document, however long the list is.
  const PAGE_ROWS = 100;
  /** Events kept while the newest ones are on screen. */
  const MAX_EVENTS = 1000;

  function pageOf(list, items, size = PAGE_ROWS) {
    const first = state.firstRow[list] || 0;
    return items.slice(first, first + size);
  }

  function renderPager(list, total, more = false, { size = PAGE_ROWS, unit = "" } = {}) {
    if (total <= size && !more) return "";
    const first = state.firstRow[list] || 0;
    const last = Math.min(first + size, total);
    const what = list.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
    return `
      <div class="pager">
        <button class="btn btn-sm" id="${list}-previous" aria-label="Previous ${what}" data-list="${list}" data-first="${Math.max(0, first - size)}" ${first === 0 ? "disabled" : ""}>Previous</button>
        <span>${unit}${first + 1}–${last} of ${total}${more ? "+" : ""}</span>
        <button class="btn btn-sm" id="${list}-next" aria-label="Next ${what}" data-list="${list}" data-first="${first + size}" ${last >= total && !more ? "disabled" : ""}>Next</button>
      </div>
    `;
  }

  async function turnPage(list, first) {
    const older = list === "events" && first + PAGE_ROWS > state.events.length && state.moreEvents;
    // Set before loading, so that the events of this page are not dropped meanwhile.
    state.firstRow[list] = first;
    if (older) {
      await loadOlderEvents();
      if (state.firstRow.events >= state.events.length) state.firstRow.events = Math.max(0, state.firstRow.events - PAGE_ROWS);
    }
    render();
  }

  // ── Socket.IO ──────────────────────────────────────────────────────
  const socket = io({ transports: ["websocket", "polling"], auth: token ? { token } : {} });

  socket.on("connect_error", (err) => {
    if (err.message === "Unauthorized") askForToken();
  });

  socket.on("connect", () => {
    state.connected = true;
    // What happened while disconnected is lost here, not on the server: start again from there.
    // The server sends its default world unasked.
    if (state.selectedWorldId || state.selectedRunId) requestSnapshot();
    render();
  });

  socket.on("disconnect", () => {
    state.connected = false;
    render();
  });

  function requestSnapshot() {
    socket.emit("request:snapshot", { worldId: state.selectedWorldId || undefined, runId: state.selectedRunId || undefined });
  }

  // This page only asks for snapshots, so what it asked for is not there: the address is wrong, or
  // Studio was restarted. The latest run of the same world comes closest.
  socket.on("error", () => {
    if (!state.selectedWorldId && !state.selectedRunId) return;
    const run = { worldId: state.selectedRunId ? state.selectedWorldId : "" };
    changeRun(run);
    state.lost = true;
    loadWorlds();
    arrive(run);
  });

  const isOnScreen = ({ worldId, runId }) =>
    state.selectedRunId ? runId === state.selectedRunId : !state.selectedWorldId || worldId === state.selectedWorldId;

  socket.on("world:snapshot", (data) => {
    if (!isOnScreen(data)) return;
    state.selectedWorldId = data.worldId;
    state.world = {
      worldId: data.worldId,
      runId: data.runId,
      status: data.status,
      tick: data.tick,
      activeAgents: data.agents.filter((a) => a.status === "running" || a.status === "idle").length,
      eventCount: data.eventCount,
    };
    state.agents = data.agents;
    refreshSoon();
    if (state.eventTypeFilter || state.eventAgentFilter) {
      loadEvents();
    } else {
      eventsRequest++;
      state.events = [];
      state.firstRow.events = 0;
      addEvents(data.recentEvents);
      state.moreEvents = data.eventCount > state.events.length;
    }
    render();
  });

  socket.on("world:update", (data) => {
    if (!isOnScreen(data)) return;
    const world = state.world;
    if (world && data.runId !== world.runId && world.status !== "stopped") return;
    // The first update of a world, another run of it, or a gap.
    if (!world || data.runId !== world.runId || data.eventCount - data.events.length > world.eventCount) {
      requestSnapshot();
      return;
    }
    const ticked = data.tick !== world.tick;
    world.status = data.status;
    world.tick = data.tick;
    world.activeAgents = data.activeAgents;
    world.eventCount = Math.max(world.eventCount, data.eventCount);
    for (const agent of state.agents) {
      if (data.statuses[agent.id]) agent.status = data.statuses[agent.id];
    }
    addEvents(data.events.filter(matchesFilters));
    if (ticked && state.page === "perception" && !state.perception.loading) loadPerception();
    refreshSoon();
    render();
  });

  socket.on("world:status", (data) => {
    // Several runs can share a world: its branches, for example.
    if (state.world && data.runId === state.world.runId) state.world.status = data.status;
    loadWorlds();
    render();
  });

  function matchesFilters(event) {
    return (!state.eventTypeFilter || event.type === state.eventTypeFilter)
      && (!state.eventAgentFilter || event.agentId === state.eventAgentFilter);
  }

  /** Adds newer events. The same event can come from a snapshot and from an update. */
  function addEvents(events) {
    const newest = state.events.reduce((max, event) => Math.max(max, event.seq), -1);
    const added = events.filter((event) => event.seq > newest);
    if (added.length === 0) return;
    state.events = [...added, ...state.events];
    sortEventsNewestFirst(state.events);
    // Someone reading older rows keeps them in place.
    if (state.firstRow.events) state.firstRow.events += added.length;
    const keep = Math.max(MAX_EVENTS, (state.firstRow.events || 0) + PAGE_ROWS);
    if (state.events.length > keep) {
      state.events.length = keep;
      state.moreEvents = true;
    }
  }

  // ── API helpers ────────────────────────────────────────────────────
  async function api(path, options) {
    const res = await authFetch("/api" + path, options);
    return res.json();
  }

  let runChanges = 0;

  /** An answer about the run on screen. It never comes if another run is there by then. */
  async function ofRun(answer) {
    const change = runChanges;
    const value = await answer;
    return change === runChanges ? value : new Promise(() => {});
  }

  function withWorld(path) {
    const { selectedWorldId, selectedRunId } = state;
    if (!selectedWorldId && !selectedRunId) return path;
    const which = selectedRunId ? `runId=${encodeURIComponent(selectedRunId)}` : `worldId=${encodeURIComponent(selectedWorldId)}`;
    return `${path}${path.includes("?") ? "&" : "?"}${which}`;
  }

  /** Leaves what is known of a run, and asks for another one. {@link arrive} loads the page. */
  function changeRun({ worldId, runId = "" }) {
    state.selectedWorldId = worldId;
    state.selectedRunId = runId;
    state.lost = false;
    runChanges++;
    eventsRequest++;
    state.world = null;
    state.agents = [];
    state.events = [];
    state.moreEvents = false;
    state.graph = null;
    state.report = null;
    state.narrative = null;
    state.followed = [];
    state.changes = null;
    state.changesSince = "";
    agentDetail = null;
    requestSnapshot();
  }

  const askRun = (path) => ofRun(api(withWorld(path)));

  async function loadCapabilities() {
    state.capabilities = await askRun("/stores");
    render();
  }

  async function loadWorlds() {
    try {
      const data = await api("/worlds");
      state.worlds = data.worlds || [];
      state.worldRuns = data.runs || [];
      // Which one to show when none was asked for is up to the server, which may have had none until now.
      if (!state.selectedWorldId && !state.selectedRunId && state.worlds.length > 0) requestSnapshot();
    } catch {
      state.worlds = [];
      state.worldRuns = [];
    }
    render();
  }

  async function fetchEvents(before) {
    const params = new URLSearchParams({ limit: "200" });
    if (state.eventTypeFilter) params.set("type", state.eventTypeFilter);
    if (state.eventAgentFilter) params.set("agent", state.eventAgentFilter);
    if (before !== undefined) params.set("before", before);
    const data = await askRun("/events?" + params);
    const events = data.events || [];
    return { events, more: data.total > events.length };
  }

  let eventsRequest = 0;

  async function loadEvents() {
    const request = ++eventsRequest;
    const { events, more } = await fetchEvents();
    if (request !== eventsRequest) return;
    // Those that came in after the server answered.
    const newest = events.reduce((max, event) => Math.max(max, event.seq), -1);
    state.events = [...state.events.filter((event) => event.seq > newest && matchesFilters(event)), ...events];
    state.moreEvents = more;
    state.firstRow.events = 0;
    sortEventsNewestFirst(state.events);
    render();
  }

  async function loadOlderEvents() {
    const request = ++eventsRequest;
    const oldest = state.events.reduce((min, event) => Math.min(min, event.seq), Infinity);
    const { events, more } = await fetchEvents(oldest);
    if (request !== eventsRequest) return;
    state.events.push(...events);
    state.moreEvents = more;
  }

  async function loadAgents() {
    const data = await askRun("/agents");
    if (data.agents) state.agents = data.agents;
    render();
  }

  async function loadTuning() {
    try {
      const data = await askRun("/tuning/agents");
      state.tuningAgents = data.agents || [];
    } catch {
      state.tuningAgents = [];
    }
    render();
  }

  // ── Who changed ────────────────────────────────────────────────────
  let changesRequest = 0;

  async function loadChanges() {
    const request = ++changesRequest;
    const since = state.changesSince;
    const changes = await askRun(`/changes${since ? `?since=${encodeURIComponent(since)}` : ""}`).catch(() => null);
    if (request !== changesRequest || !changes) return;
    if (changes.error) {
      // Studio keeps the latest moments only, so this one may be gone.
      state.changesSince = "";
      if (since) loadChanges();
      return;
    }
    state.changes = changes;
    if ((state.firstRow.changes || 0) >= (changes.agents?.length ?? 0)) state.firstRow.changes = 0;
    render();
  }

  const REFRESH_MS = 500;
  let refreshing;

  /** The state of the agents does not come with the events. It is asked for again, but not at each update. */
  function refreshSoon() {
    refreshing ??= setTimeout(() => {
      refreshing = undefined;
      if (state.page === "dashboard") loadChanges();
      if (state.panel?.kind === "agent" && agentDetail?.id === state.panel.id) loadAgentDetail(state.panel.id);
    }, REFRESH_MS);
  }

  // ── Perception layer ───────────────────────────────────────────────
  async function loadPerception() {
    state.perception.loading = true;
    state.perception.error = null;
    try {
      const [statusRes, stimuliRes, topicsRes] = await Promise.all([
        askRun("/perception/status"),
        askRun("/perception/stimuli"),
        askRun("/perception/topics"),
      ]);

      state.perception.status = statusRes && !statusRes.error ? statusRes : null;
      state.perception.stimuli = stimuliRes?.stimuli || [];
      state.perception.topics = topicsRes?.topics || [];
      state.perception.tick = statusRes?.currentTick ?? stimuliRes?.tick ?? null;

      if (state.perception.agentId) {
        const [perceptsRes, needsRes] = await Promise.all([
          askRun(`/perception/percepts/${encodeURIComponent(state.perception.agentId)}`),
          askRun(`/perception/needs/${encodeURIComponent(state.perception.agentId)}`),
        ]);
        state.perception.percepts = perceptsRes?.percepts || [];
        state.perception.needs = needsRes?.needs || [];
      } else {
        state.perception.percepts = [];
        state.perception.needs = [];
      }

      if (statusRes?.error) {
        state.perception.error = statusRes.error;
      }
    } catch (err) {
      state.perception.error = err && err.message ? err.message : String(err);
    } finally {
      state.perception.loading = false;
      render();
    }
  }

  // ── Navigation ─────────────────────────────────────────────────────
  /** `run` is for a run that is not on screen. */
  function navigate(page, run = null) {
    state.page = page;
    state.panel = null;
    if (run) changeRun(run);
    writeAddress({ step: true });
    arrive(run);
  }

  const panelOf = (kind, id, trail = []) => ({ kind, id, trail });
  /** What opened the panel. It gets the focus back. */
  let opener = null;

  /** Opens an agent or the reasons of an action beside the page, which stays as it is. */
  function openPanel(kind, id, from) {
    const { panel } = state;
    if (panel?.kind === kind && panel.id === id) return;
    if (!panel) opener = selectorOf(from);
    showPanel(panelOf(kind, id, panel ? [...panel.trail, { kind: panel.kind, id: panel.id }] : []));
  }

  function showPanel(panel) {
    state.panel = panel;
    writeAddress({ step: true });
    arriveAtPanel();
  }

  function arriveAtPanel() {
    for (const list of PANEL_LISTS) delete state.firstRow[list];
    render();
    loadPanel();
  }

  function loadPanel() {
    if (state.panel?.kind === "agent") loadAgentDetail(state.panel.id);
    if (state.panel?.kind === "why") loadWhy(state.panel.id);
  }

  /** Shows the page that the state says. */
  function arrive(anotherRun) {
    state.menuOpen = false;
    state.firstRow = {};
    render();
    // What a run has decides what its pages load.
    if (anotherRun) loadCapabilities().then(loadPage);
    else loadPage();
  }

  function loadPage() {
    const { page } = state;
    if (page === "agents") loadAgents();
    if (page === "events") loadEvents();
    if (page === "graph") loadGraph();
    if (page === "report") loadReport();
    if (page === "worlds") loadWorlds();
    if (page === "scenarios") loadScenarios();
    if (page === "dashboard") {
      loadChanges();
      loadTuning();
    }
    if (page === "perception") loadPerception();
    loadPanel();
  }

  // ── Graph loading ──────────────────────────────────────────────────
  async function loadGraph() {
    if (!state.capabilities?.stores?.graph?.connected) return;
    const data = await askRun("/graph");
    state.graph = data;
    render({ redraw: true });
  }

  /** All the relationships between the same two agents are one line of the graph, whatever their directions. */
  function linesOfGraph({ nodes, relationships }) {
    const known = new Set(nodes.map((n) => n.id));
    const lines = new Map();
    for (const relationship of relationships) {
      const { from, to } = relationship;
      if (!known.has(from) || !known.has(to) || from === to) continue;
      const key = JSON.stringify([from, to].sort());
      if (!lines.has(key)) lines.set(key, { ends: [from, to], relationships: [] });
      lines.get(key).relationships.push(relationship);
    }
    return [...lines.values()].map((one) => ({
      ...one,
      strength: Math.max(...one.relationships.map(strengthOf)),
      name: [...new Set(one.relationships.map((r) => r.type))].join(", "),
    })).sort((a, b) => b.strength - a.strength);
  }
  const strengthOf = (relationship) => relationship.strength ?? 0.5;

  const STATUS_COLORS = { running: "#3fb950", paused: "#d29922", stopped: "#f85149" };
  /** A shape for each status, so that the colour is not all there is. */
  function drawStatus(ctx, status, x, y) {
    ctx.fillStyle = STATUS_COLORS[status] ?? INK.muted;
    ctx.beginPath();
    if (status === "running") {
      ctx.moveTo(x - 4, y - 5);
      ctx.lineTo(x + 6, y);
      ctx.lineTo(x - 4, y + 5);
    } else if (status === "paused") {
      ctx.rect(x - 4, y - 5, 3, 10);
      ctx.rect(x + 1, y - 5, 3, 10);
    } else if (status === "stopped") {
      ctx.rect(x - 4, y - 4, 8, 8);
    } else {
      ctx.arc(x, y, 4, 0, Math.PI * 2);
    }
    ctx.fill();
  }

  function graphLegend() {
    const mark = (text, color) => `<span class="legend-mark" style="color:${color}" aria-hidden="true">${text}</span>`;
    return legend([
      [mark("○", "#58a6ff"), "person"],
      [mark("□", "#bc8cff"), "control agent"],
      [mark("▶", "#3fb950"), "running"],
      [mark("❚❚", "#d29922"), "paused"],
      [mark("■", "#f85149"), "stopped"],
      [mark("●", "#8b949e"), "idle"],
    ], "The thicker the line, the stronger the relationship. Point at an agent to see only its own.");
  }

  function graphValues() {
    const { nodes, relationships } = state.graph;
    const names = new Map(nodes.map((n) => [n.id, n.name]));
    const nameOf = (id) => names.get(id) ?? id;
    return {
      head: ["From", "To", "Relationship", "Strength"],
      rows: relationships.map((r) => [nameOf(r.from), nameOf(r.to), r.type, strengthOf(r).toFixed(2)]),
    };
  }

  function renderGraph() {
    const container = document.getElementById("graph-canvas");
    if (!container || !state.graph) return;

    const chart = addCanvas(container, `Graph of ${plural(state.graph.nodes.length, "agent")} and ${plural(state.graph.relationships.length, "relationship")}. Show values has them as a table.`, 0);
    const { canvas, ctx, width, height } = chart;
    const nodes = state.graph.nodes.map((n, i) => ({
      ...n,
      x: width / 2 + Math.cos((i / state.graph.nodes.length) * Math.PI * 2) * 180,
      y: height / 2 + Math.sin((i / state.graph.nodes.length) * Math.PI * 2) * 180,
      vx: 0,
      vy: 0,
    }));
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const edges = linesOfGraph(state.graph).map((edge) => ({ ...edge, a: nodeMap.get(edge.ends[0]), b: nodeMap.get(edge.ends[1]) }));

    // How long a relationship would like to be: enough to read what is around it.
    const rest = Math.max(120, Math.min(width, height) * 0.42);

    // Simple force simulation
    function simulate() {
      // Repulsion between nodes
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const dx = nodes[j].x - nodes[i].x;
          const dy = nodes[j].y - nodes[i].y;
          const dist = Math.sqrt(dx * dx + dy * dy) || 1;
          const force = 2000 / (dist * dist);
          const fx = (dx / dist) * force;
          const fy = (dy / dist) * force;
          nodes[i].vx -= fx;
          nodes[i].vy -= fy;
          nodes[j].vx += fx;
          nodes[j].vy += fy;
        }
      }

      // Attraction along edges
      for (const { a, b, strength } of edges) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const force = (dist - rest) * 0.005 * strength;
        a.vx += (dx / dist) * force;
        a.vy += (dy / dist) * force;
        b.vx -= (dx / dist) * force;
        b.vy -= (dy / dist) * force;
      }

      // Center gravity
      for (const node of nodes) {
        node.vx += (width / 2 - node.x) * 0.001;
        node.vy += (height / 2 - node.y) * 0.001;
        node.vx *= 0.9;
        node.vy *= 0.9;
        // Inside, with room for the name.
        node.x = Math.min(Math.max(node.x + node.vx, 40), width - 40);
        node.y = Math.min(Math.max(node.y + node.vy, 24), height - 40);
      }
    }

    /** The agent under the pointer: only what is about it stands out. */
    let pointed = null;
    let settled = false;

    function draw() {
      ctx.clearRect(0, 0, width, height);
      const own = (edge) => !pointed || edge.a === pointed || edge.b === pointed;
      const near = new Set(pointed ? edges.filter(own).flatMap(({ a, b }) => [a, b]) : nodes).add(pointed);

      for (const edge of edges) {
        const { a, b, strength } = edge;
        line(ctx, [[a.x, a.y], [b.x, b.y]], {
          color: own(edge) ? `rgba(88, 166, 255, ${0.35 + strength * 0.5})` : "#21262d",
          width: Math.max(1, strength * 4),
        });
      }

      for (const node of nodes) {
        ctx.globalAlpha = near.has(node) ? 1 : 0.35;
        ctx.beginPath();
        if (node.role === "control") ctx.rect(node.x - 16, node.y - 16, 32, 32);
        else ctx.arc(node.x, node.y, 18, 0, Math.PI * 2);
        ctx.fillStyle = "#161b22";
        ctx.fill();
        ctx.strokeStyle = node.role === "control" ? "#bc8cff" : "#58a6ff";
        ctx.lineWidth = 2;
        ctx.stroke();
        drawStatus(ctx, node.status, node.x, node.y);
        // On a ground of its own, or the lines would cross it.
        ctx.font = FONT;
        const half = ctx.measureText(node.name).width / 2 + 2;
        ctx.fillStyle = INK.dark;
        ctx.fillRect(node.x - half, node.y + 21, 2 * half, 15);
        write(ctx, node.name, node.x, node.y + 32, { color: INK.text, align: "center" });
      }
      ctx.globalAlpha = 1;

      // The names of the relationships, the strongest first, each where it covers nothing. One without room is left out.
      if (!settled) return;
      ctx.font = FONT;
      const taken = nodes.flatMap(({ x, y, name }) => {
        const half = ctx.measureText(name).width / 2 + 2;
        return [[x - 20, y - 20, x + 20, y + 20], [x - half, y + 20, x + half, y + 36]];
      });
      for (const edge of edges.filter(own)) {
        const { a, b } = edge;
        const text = short(edge.name, 24);
        const half = ctx.measureText(text).width / 2 + 3;
        for (const part of [0.5, 0.4, 0.6, 0.3, 0.7]) {
          const [x, y] = [a.x + (b.x - a.x) * part, a.y + (b.y - a.y) * part];
          const box = [x - half, y - 8, x + half, y + 8];
          if (box[0] < 0 || box[2] > width || taken.some((other) => box[0] < other[2] && other[0] < box[2] && box[1] < other[3] && other[1] < box[3])) continue;
          taken.push(box);
          ctx.fillStyle = INK.dark;
          ctx.fillRect(box[0], box[1], 2 * half, 16);
          write(ctx, text, x, y + 4, { align: "center" });
          break;
        }
      }
    }

    const describe = (r) => `${nodeMap.get(r.from).name} to ${nodeMap.get(r.to).name}: ${r.type}, ${strengthOf(r).toFixed(2)}`;
    const some = (list) => [...list.slice(0, 8), ...(list.length > 8 ? [`and ${list.length - 8} more`] : [])];
    const farFrom = ({ a, b }, x, y) => {
      const [dx, dy] = [b.x - a.x, b.y - a.y];
      const part = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(a.x + dx * part - x, a.y + dy * part - y);
    };
    const point = (node) => {
      if (node === pointed) return;
      pointed = node;
      draw();
    };
    explain(chart, (x, y) => {
      const node = nodes.find((n) => Math.hypot(n.x - x, n.y - y) <= 22) ?? null;
      point(node);
      if (node) {
        const own = edges.filter(({ a, b }) => a === node || b === node).flatMap((edge) => edge.relationships);
        return { lines: [`${node.name}, ${node.status ?? "idle"}`, ...some(own.map(describe))] };
      }
      const edge = edges.find((one) => farFrom(one, x, y) <= 6);
      return edge ? { lines: [edge.ends.map((id) => nodeMap.get(id).name).join(" and "), ...some(edge.relationships.map(describe))] } : null;
    });
    canvas.addEventListener("pointerleave", (event) => {
      if (event.pointerType !== "touch") point(null);
    });

    let frame = 0;
    function loop() {
      // Another canvas took its place.
      if (!canvas.isConnected) return;
      simulate();
      frame++;
      settled = frame >= 200;
      draw();
      if (!settled) requestAnimationFrame(loop);
    }
    loop();
  }

  // ── Agent detail ───────────────────────────────────────────────────
  let agentDetail = null;
  let agentMemories = null;
  let agentRelationships = null;
  let agentSnapshots = null;
  let agentObservability = null;

  let agentRequest = 0;

  async function loadAgentDetail(id) {
    const request = ++agentRequest;
    const path = `/agents/${encodeURIComponent(id)}`;
    const { memory, graph, persistence } = state.capabilities?.stores ?? {};
    const detail = await askRun(path);
    const [observability, memories, relationships, snapshots] = detail.error ? [] : await Promise.all([
      askRun(`${path}/observability`).catch(() => null),
      memory?.connected && askRun(`${path}/memories?limit=50`),
      graph?.connected && askRun(`${path}/relationships`),
      persistence?.connected && askRun(`${path}/snapshots?limit=10`),
    ]);
    // Another one was opened in the meantime.
    if (request !== agentRequest) return;
    agentDetail = detail.error ? { id, error: detail.error } : detail;
    agentObservability = observability ?? null;
    agentMemories = memories ? memories.memories || [] : null;
    agentRelationships = relationships ? relationships.relationships || [] : null;
    agentSnapshots = snapshots ? snapshots.snapshots || [] : null;
    render();
  }

  // ── Render ─────────────────────────────────────────────────────────
  let scheduled = false;
  let redrawCharts = false;

  /** Asks for the page to be drawn at the next frame, once however often it is asked. */
  function render({ redraw = false } = {}) {
    redrawCharts ||= redraw;
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      paint();
    });
  }

  function paint() {
    const app = document.getElementById("app");
    if (state.needsToken) {
      // Later renders must not wipe what the user is typing.
      if (document.getElementById("token-input")) return;
      app.innerHTML = renderTokenForm();
      attachTokenForm();
      return;
    }
    if (!document.getElementById("page")) {
      app.innerHTML = `
        <a class="skip-link" id="skip-link" href="#page">Skip to the page</a>
        <div class="app">
          <header class="sidebar">
            <div class="sidebar-header">
              <span class="logo" aria-hidden="true">&#x1F30D;</span> WorldSim Studio
              <button class="btn btn-sm btn-quiet" id="menu-toggle" aria-controls="nav" aria-expanded="false">Menu</button>
            </div>
            <nav class="sidebar-nav" id="nav" aria-label="Pages"></nav>
            <section class="sidebar-status" aria-label="World">
              <div id="worlds"></div>
              <div class="world-status" id="status"></div>
              <div id="controls"></div>
            </section>
          </header>
          <main class="main" id="page" tabindex="-1" aria-labelledby="page-title"></main>
          <aside class="panel" id="panel" tabindex="-1" aria-labelledby="panel-title" hidden></aside>
        </div>
      `;
      document.getElementById("skip-link").addEventListener("click", (event) => {
        // Its address would take the place of the address of the page.
        event.preventDefault();
        document.getElementById("page").focus();
      });
      document.getElementById("menu-toggle").addEventListener("click", () => {
        state.menuOpen = !state.menuOpen;
        render();
      });
    }
    const focused = document.activeElement;
    document.querySelector(".app").classList.toggle("menu-open", state.menuOpen);
    document.getElementById("menu-toggle").setAttribute("aria-expanded", state.menuOpen);
    if (setPart("nav", renderNav())) attachNav(document.getElementById("nav"));
    if (setPart("worlds", renderWorldSelector())) {
      document.getElementById("world-selector").addEventListener("change", (event) => {
        // The other world may not have what is in the panel.
        navigate(state.page, { worldId: event.target.value });
      });
    }
    setPart("status", renderStatus());
    paintControls();

    const typed = typedText();
    const changed = setPart("page", renderPage());
    if (changed) {
      hideTip();
      if (paintedPage === state.page) restoreText(typed);
      attachHandlers();
      document.title = `${document.getElementById("page-title").textContent.trim()} - WorldSim Studio`;
    }
    const panel = paintPanel();
    if (paintedPage !== null && paintedPage !== state.page) startOfPage();
    else if (panel === "opened") document.getElementById("panel").focus({ preventScroll: true });
    else if (panel === "closed") returnFocus();
    else restoreFocus(focused);
    paintedPage = state.page;
    writeAddress();
    // A chart is as wide as the panel lets it be.
    const redraw = changed || panel !== null || redrawCharts;
    redrawCharts = false;
    if (redraw) drawCharts();
  }

  let paintedPage = null;
  /** The panel on screen. Undefined before the first one, "" when there is none. */
  let paintedPanel;
  const painted = {};

  /** Says whether the panel was opened or closed. One that was there from the start takes no focus. */
  function paintPanel() {
    const { panel } = state;
    const element = document.getElementById("panel");
    const name = panel ? `${panel.kind} ${panel.id}` : "";
    const before = paintedPanel;
    const scrolled = document.documentElement.scrollTop;
    paintedPanel = name;
    if (setPart("panel", panel ? renderPanel() : "")) attachPanel(element);
    if (before === name) return null;
    element.hidden = !panel;
    element.scrollTop = 0;
    // On a small screen the panel takes the place of the page, which is found again where it was.
    if (!before) pageScrolled = scrolled;
    document.querySelector(".app").classList.toggle("panel-open", !!panel);
    if (panel) document.documentElement.scrollTop = element.offsetTop;
    else if (before) document.documentElement.scrollTop = pageScrolled;
    if (before === undefined) return null;
    return panel ? "opened" : "closed";
  }

  let pageScrolled = 0;

  function returnFocus() {
    if (opener) document.querySelector(opener)?.focus({ preventScroll: true });
    opener = null;
    if (!document.getElementById("page").contains(document.activeElement)) document.getElementById("page").focus({ preventScroll: true });
  }

  /** A page that was asked for is read from its title, and the next Tab goes into it. */
  function startOfPage() {
    const page = document.getElementById("page");
    page.scrollTop = 0;
    // On a small screen the whole document scrolls.
    document.documentElement.scrollTop = 0;
    page.focus({ preventScroll: true });
  }

  /** What had the focus may have been drawn again. The browser would go back to the start of the document. */
  function restoreFocus(focused) {
    if (focused === document.body || document.activeElement !== document.body) return;
    const same = selectorOf(focused);
    if (same) document.querySelector(same)?.focus({ preventScroll: true });
    if (document.activeElement !== document.body) return;
    // What had it is gone. In the panel, the place to go on from is the panel.
    document.getElementById(state.panel ? "panel" : "page").focus({ preventScroll: true });
  }

  /** Finds an element again after it was drawn anew. */
  function selectorOf(element) {
    const names = [...element.attributes].filter(({ name }) => name === "id" || name.startsWith("data-"));
    return names.map(({ name, value }) => `[${name}="${value.replace(/["\\]/g, "\\$&")}"]`).join("");
  }

  /** Replaces a part of the page, only if it is different. */
  function setPart(id, html) {
    if (painted[id] === html) return false;
    painted[id] = html;
    document.getElementById(id).innerHTML = html;
    return true;
  }

  function typedText() {
    const inputs = [...document.querySelectorAll("#page input[id]")].filter((input) => input.type !== "file");
    return inputs
      .filter((input) => input.value !== input.defaultValue || input === document.activeElement)
      .map((input) => ({
        id: input.id,
        value: input.value,
        focus: input === document.activeElement ? [input.selectionStart, input.selectionEnd] : null,
      }));
  }

  function restoreText(typed) {
    for (const { id, value, focus } of typed) {
      const input = document.getElementById(id);
      if (!input) continue;
      input.value = value;
      if (focus) {
        input.focus();
        input.setSelectionRange(...focus);
      }
    }
  }

  /** Narrower than this, the names and the legends of a chart do not fit: it scrolls instead. */
  const CHART_WIDTH = 480;
  const listed = (items) => items.slice(0, 20).join(", ") + (items.length > 20 ? ` and ${items.length - 20} more` : "");

  /** More dots than this on a side, and a browser may draw nothing at all. */
  const MAX_DOTS = 16_384;

  /** An empty canvas in place of what the container has. `label` is all that a screen reader gets of it. */
  function addCanvas(container, label, minWidth = CHART_WIDTH) {
    hideTip();
    const box = container.getBoundingClientRect();
    const scrolled = container.scrollLeft;
    const canvas = document.createElement("canvas");
    // Without the border.
    const room = container.clientWidth || box.width;
    const width = Math.max(room, minWidth);
    // Before the height is read: the scroll bar takes some of it.
    container.style.overflowX = width > room ? "scroll" : "hidden";
    const height = container.clientHeight || box.height;
    // As many dots as the screen has, so that text is sharp.
    const density = Math.min(devicePixelRatio || 1, Math.max(1, MAX_DOTS / Math.max(width, height)));
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", label);
    container.replaceChildren(canvas);
    container.scrollLeft = scrolled;
    if (width > room) {
      container.tabIndex = 0;
      container.setAttribute("role", "region");
      container.setAttribute("aria-label", container.closest(".card").querySelector("h2").textContent);
    } else {
      for (const name of ["tabindex", "role", "aria-label"]) container.removeAttribute(name);
    }
    const ctx = canvas.getContext("2d");
    ctx.scale(density, density);
    return { container, canvas, ctx, width, height };
  }

  function drawCharts() {
    if (state.page === "graph") renderGraph();
    if (state.page !== "report" || !state.report) return;
    if (state.reportSubTab === "overview") {
      drawMoodHeatmap();
      drawEnergyChart();
      drawActionBars();
    }
    if (state.reportSubTab === "network" && state.report.network) drawLine("density");
    if (state.reportSubTab === "dialogue" && state.report.dialogue) {
      drawVoiceBars();
      drawMatrix();
    }
    if (state.reportSubTab === "archetypes" && state.report.archetypes) {
      drawLine("moodVariance");
      drawLine("contagion");
    }
  }

  function renderNav() {
    const cap = state.capabilities;
    const hasGraph = cap?.stores?.graph?.connected;
    const hasPersistence = cap?.stores?.persistence?.connected;
    const hasVector = cap?.stores?.vector?.connected;
    return `
      ${navItem("dashboard", "Dashboard")}
      ${navItem("agents", "Agents")}
      ${navItem("events", "Event Log")}
      ${navItem("perception", "Perception")}
      ${navItem("graph", "Relationships", !hasGraph)}
      ${navItem("scenarios", "Scenarios")}
      ${navItem("report", "Report")}
      ${navItem("worlds", "World Runs")}
      ${navItem("conversations", "Conversations", !hasPersistence)}
      ${navItem("search", "Semantic Search", !hasVector)}
      ${navItem("setup", "Store Setup")}
    `;
  }

  function renderWorldSelector() {
    return `
      <select id="world-selector" class="filter-select" style="width:100%" aria-label="World">
        ${state.worlds.length === 0 ? '<option value="">No world yet</option>' : ""}
        ${state.worlds.map((w) => `<option value="${esc(w.worldId)}" ${state.selectedWorldId === w.worldId ? "selected" : ""}>${esc(w.worldId)} (${esc(w.status)})</option>`).join("")}
      </select>
      ${state.lost ? '<div class="world-lost" role="alert">What you asked for is no longer in Studio. This is the latest run.</div>' : ""}
    `;
  }

  function renderStatus() {
    const status = state.world?.status ?? "unknown";
    return `
      <div>WS: ${state.connected ? "Connected" : "Disconnected"}</div>
      <div>World: <span class="status status-${status}">${status}</span></div>
      ${state.world ? `<div>Tick: ${state.world.tick ?? 0}</div><div>Run: ${esc(state.world.runId.slice(0, 8))}</div>` : ""}
    `;
  }

  const isLive = () => ["bootstrapping", "running", "paused"].includes(state.world?.status);

  /** Apart from the status, which changes at each tick: a button replaced under the mouse loses the click. */
  function renderControls() {
    const control = state.control.runId === state.world?.runId ? state.control : {};
    const error = control.error ? `<div class="world-controls-error" role="alert">${esc(control.error)}</div>` : "";
    if (!isLive()) return error;
    const button = (action, label, style = "") => `<button class="btn btn-sm ${style}" data-control="${action}" ${control.confirming ? 'aria-describedby="stop-question"' : ""}>${label}</button>`;
    if (control.confirming) {
      return `
        <div class="world-controls-question" id="stop-question">Stop this world? It cannot be resumed.</div>
        <div class="world-controls">${button("stop", "Stop world", "btn-danger")}${button("cancel", "Cancel")}</div>
      `;
    }
    return `
      <div class="world-controls">
        ${state.world.status === "paused" ? button("resume", "Resume") : button("pause", "Pause")}
        ${button("ask", "Stop", "btn-danger")}
      </div>
      ${error}
    `;
  }

  function paintControls() {
    const root = document.getElementById("controls");
    const focused = root.contains(document.activeElement);
    if (!setPart("controls", renderControls())) return;
    root.querySelectorAll("[data-control]").forEach((el) => {
      el.addEventListener("click", () => controlWorld(el.getAttribute("data-control")));
    });
    // Someone who uses the keyboard stays here. Enter pressed twice must not stop the world.
    if (focused) (root.querySelector("[data-control=cancel]") || root.querySelector("button"))?.focus();
  }

  async function controlWorld(action) {
    const { runId } = state.world;
    if (state.control.sending) return;
    const sending = action !== "ask" && action !== "cancel";
    const control = state.control = { runId, confirming: action === "ask", error: null, sending };
    render();
    if (!sending) return;
    try {
      const res = await authFetch(`/api/world/${action}?runId=${encodeURIComponent(runId)}`, { method: "POST" });
      const answer = await res.json();
      if (!res.ok) control.error = answer.error;
      if (answer.status && state.world?.runId === runId) state.world.status = answer.status;
    } catch (err) {
      control.error = `Studio did not answer: ${err.message}`;
    }
    control.sending = false;
    render();
  }

  function navItem(page, label, disabled) {
    const current = page === state.page;
    return `<button class="nav-item ${current ? "active" : ""}" data-nav="${page}" ${current ? 'aria-current="page"' : ""} ${disabled ? "disabled" : ""}>
      ${label}
      ${disabled ? '<span class="badge">N/A</span>' : ""}
    </button>`;
  }

  function renderPage() {
    switch (state.page) {
      case "dashboard": return renderDashboard();
      case "agents": return renderAgents();
      case "events": return renderEvents();
      case "perception": return renderPerceptionPage();
      case "graph": return renderGraphPage();
      case "scenarios": return renderScenariosPage();
      case "report": return renderReportPage();
      case "worlds": return renderWorldRunsPage();
      case "conversations": return renderConversations();
      case "search": return renderSearch();
      case "setup": return renderSetup();
      default: return renderDashboard();
    }
  }

  // ── Pages ──────────────────────────────────────────────────────────

  /** Rows of the first page: enough to see what goes on, and few enough to see all of it. */
  const FIRST_ROWS = 8;

  function renderDashboard() {
    const tuningOutliers = (state.tuningAgents || []).filter((a) => (a.warnings || []).length > 0);
    return `
      <h1 class="section-title" id="page-title">Dashboard</h1>
      ${renderNow()}
      ${state.world ? `
      <div class="now-grid">
        ${renderChanges()}
        <div class="card" id="happening">
          <div class="card-header">
            <h2 class="card-title">${isLive() ? "What is happening" : "What happened last"}</h2>
            <button class="btn btn-sm btn-quiet" data-nav="events">See all events</button>
          </div>
          <div class="event-list">
            ${state.events.slice(0, FIRST_ROWS).map((event) => renderEventRow(event)).join("")}
            ${state.events.length === 0 ? '<div class="empty-state-text">Nothing yet.</div>' : ""}
          </div>
        </div>
      </div>` : ""}

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Connected Stores</h2>
        </div>
        ${renderStoresSummary()}
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Cost & Latency Tuning</h2>
          <span class="badge">${tuningOutliers.length} outliers</span>
        </div>
        <div class="event-list">
          ${tuningOutliers.slice(0, 8).map((t) => `
            <div class="event-row">
              <span class="event-type">${esc(t.agentId)}</span>
              <span class="event-agent">${(t.warnings || []).join(", ") || "ok"}</span>
              <span class="event-payload">avgLatency=${Number(t.avgLatencyMs || 0).toFixed(1)}ms · tokens=${t.usage?.lifetimeTokens ?? 0}</span>
            </div>
          `).join("")}
          ${tuningOutliers.length === 0 ? '<div class="empty-state"><div class="empty-state-text">No outliers detected with current thresholds.</div></div>' : ""}
        </div>
      </div>
    `;
  }

  function renderNow() {
    const { world, agents } = state;
    if (!world) {
      if (state.worlds.length > 0) return '<p class="now">Loading...</p>';
      return `
        <p class="now">There is no world yet.</p>
        <div class="now-facts"><button class="btn btn-sm" data-nav="scenarios">Choose a scenario</button></div>`;
    }
    const tick = `tick ${world.tick ?? 0}`;
    const doing = {
      bootstrapping: "is starting", running: `is running, at ${tick}`, paused: `is paused at ${tick}`, stopped: `ended at ${tick}`,
    }[world.status] ?? `is ${world.status}, at ${tick}`;
    const facts = [plural(agents.length, "agent"), isLive() && `${world.activeAgents ?? 0} active`, plural(world.eventCount ?? state.events.length, "event")];
    return `
      <p class="now"><strong>${esc(world.worldId)}</strong> ${esc(doing)}.</p>
      <div class="now-facts">${facts.filter(Boolean).join(" &middot; ")}</div>`;
  }

  /** Who is not as they were at a moment of the run. What came after an intervention need not come from it. */
  function renderChanges() {
    const { changes } = state;
    const card = (body, choice = "") => `
      <div class="card" id="changes">
        <div class="card-header"><h2 class="card-title">Who changed</h2>${choice}</div>
        ${body}
      </div>`;
    if (!changes?.moments) return card('<div class="empty-state-text">Loading...</div>');
    const moment = changes.moments.find(({ id }) => id === changes.since);
    if (!moment) return card('<div class="empty-state-text">Studio has not seen a tick of this run, so it has nothing to compare.</div>');

    const nameOfMoment = ({ id, tick, interventions }) => (id === "start"
      ? (tick <= 1 ? "Since the start" : `Since tick ${tick}`)
      : `Since tick ${tick}: ${short(interventions.map((one) => one.interventionId).join(", "), 40)}`);
    const choice = changes.moments.length < 2 ? "" : `
      <select class="filter-select" id="changes-since" aria-label="Compare with">
        ${[...changes.moments].reverse().map((one) => `<option value="${esc(one.id)}" ${one === moment ? "selected" : ""}>${esc(nameOfMoment(one))}</option>`).join("")}
      </select>`;
    const what = moment.interventions.length === 0
      ? `<p class="change-note">${esc(nameOfMoment(moment))}${changes.moments.length < 2 ? ". There was no intervention" : ""}.</p>`
      : `${moment.interventions.map((one) => `<p class="intervention">${interventionSentence(one)}</p>`).join("")}
         <p class="change-note">What follows came after it, not necessarily because of it.</p>`;
    const rest = changes.changed - changes.moods;
    const sum = changes.changed === 0
      ? "Nobody has changed since."
      : [
        changes.moods > 0 && `${changes.moods} of ${plural(changes.total, "agent")} ${changes.moods === 1 ? "has" : "have"} another mood`,
        rest > 0 && `${rest} ${changes.moods > 0 ? "more" : `of ${plural(changes.total, "agent")}`} changed only in energy`,
      ].filter(Boolean).join(", ") + ".";
    const { agents } = changes;
    return card(`
      ${what}
      <p>${sum}${agents.length < changes.changed ? ` These are the ${agents.length} that changed most.` : ""}</p>
      ${pageOf("changes", agents, FIRST_ROWS).map(({ id, before, now }) => `
        <div class="change-row">
          ${person(id, "changes")}
          <span>${before.mood === now.mood ? `still ${esc(now.mood)}` : `${esc(before.mood)} <span aria-label="to">&rarr;</span> <strong>${esc(now.mood)}</strong>`}</span>
          <span class="change-energy">energy ${esc(before.energy)}${before.energy === now.energy ? "" : ` <span aria-label="to">&rarr;</span> ${esc(now.energy)}`}</span>
        </div>`).join("")}
      ${renderPager("changes", agents.length, false, { size: FIRST_ROWS })}
    `, choice);
  }

  function renderStoresSummary() {
    if (!state.capabilities) return "<div>Loading...</div>";
    const stores = state.capabilities.stores;
    return Object.entries(stores).map(([name, info]) => {
      const statusClass = info.connected ? "connected" : "disconnected";
      const statusText = info.connected ? "Connected" : "Not connected";
      return `<div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border)">
        <span style="text-transform:capitalize">${name}</span>
        <span class="store-guide-status ${statusClass}">${statusText}</span>
      </div>`;
    }).join("");
  }

  function renderAgents() {
    return `
      <h1 class="section-title" id="page-title">Agents</h1>
      <div class="section-subtitle">${state.agents.length} agents registered</div>
      <div class="agent-grid">
        ${pageOf("agents", state.agents).map((agent) => `
          <div class="agent-card">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <h2 class="agent-name"><button class="card-button" data-agent="${esc(agent.id)}">${esc(agent.name || agent.id)}</button></h2>
              <span class="status status-${esc(agent.status)}">${esc(agent.status)}</span>
            </div>
            <div class="agent-role">${esc(agent.role)}</div>
            ${agent.state ? `
              <div class="agent-state">
                <div class="agent-state-item">
                  <span class="agent-state-label">Mood:</span> ${esc(agent.state.mood || "—")}
                </div>
                <div class="agent-state-item">
                  <span class="agent-state-label">Energy:</span> ${esc(agent.state.energy ?? "—")}
                </div>
              </div>
              ${agent.state.goals?.length ? `
                <div style="margin-top:8px;font-size:12px;color:var(--text-muted)">
                  Goals: ${agent.state.goals.map((g) => esc(g)).join(", ")}
                </div>
              ` : ""}
            ` : ""}
            ${agent.profile?.profession ? `<div style="margin-top:6px;font-size:12px;color:var(--text-muted)">${esc(agent.profile.profession)}</div>` : ""}
          </div>
        `).join("")}
        ${renderPager("agents", state.agents.length)}
          ${state.agents.length === 0 ? '<div class="empty-state"><div class="empty-state-text">No agents registered yet.</div></div>' : ""}
      </div>
    `;
  }

  // ── The panel beside the page ──────────────────────────────────────
  /** The long lists that are in it. */
  const PANEL_LISTS = ["memories", "relationships", "whyRead", "whyMissed"];

  function renderPanel() {
    const { kind, id, trail } = state.panel;
    const title = kind === "agent" ? agentName(id) : "Why did they act?";
    return `
      <div class="panel-head">
        ${trail.length > 0 ? '<button class="btn btn-sm btn-quiet" id="panel-back">Back</button>' : ""}
        <h2 class="section-title" id="panel-title">${esc(title)}</h2>
        <button class="btn btn-sm btn-quiet" id="panel-close" aria-label="Close the panel">Close</button>
      </div>
      ${kind === "agent" ? renderAgentDetail(id) : renderWhy()}
    `;
  }

  function attachPanel(root) {
    if (!state.panel) return;
    attachLinks(root);
    const { trail } = state.panel;
    document.getElementById("panel-close").addEventListener("click", () => showPanel(null));
    document.getElementById("panel-back")?.addEventListener("click", () => {
      const { kind, id } = trail.at(-1);
      showPanel(panelOf(kind, id, trail.slice(0, -1)));
    });
  }

  function renderAgentDetail(id) {
    // Until this one comes, the last one that was open is still here.
    if (agentDetail?.id !== id) return "<div>Loading...</div>";
    const a = agentDetail;
    if (a.error) return '<div class="empty-state"><div class="empty-state-text">This agent is not in this run.</div></div>';

    return `
      <div class="section-subtitle">${esc(a.role)} &middot; <span class="status status-${esc(a.status)}">${esc(a.status)}</span></div>

      ${a.profile ? `
        <div class="card">
          <h3 class="card-title">Profile</h3>
          <div class="fact-grid">
            ${a.profile.age ? `<div><span class="agent-state-label">Age:</span> ${esc(a.profile.age)}</div>` : ""}
            ${a.profile.profession ? `<div><span class="agent-state-label">Profession:</span> ${esc(a.profile.profession)}</div>` : ""}
            ${a.profile.personality?.length ? `<div style="grid-column:1/-1"><span class="agent-state-label">Personality:</span> ${a.profile.personality.map((p) => esc(p)).join(", ")}</div>` : ""}
            ${a.profile.goals?.length ? `<div style="grid-column:1/-1"><span class="agent-state-label">Goals:</span> ${a.profile.goals.map((g) => esc(g)).join(", ")}</div>` : ""}
            ${a.profile.backstory ? `<div style="grid-column:1/-1"><span class="agent-state-label">Backstory:</span> ${esc(a.profile.backstory)}</div>` : ""}
          </div>
        </div>
      ` : ""}

      <div class="card">
        <h3 class="card-title">Internal State</h3>
        <div style="margin-top:8px;font-size:13px">
          <div><span class="agent-state-label">Mood:</span> ${esc(a.state?.mood || "—")}</div>
          <div><span class="agent-state-label">Energy:</span> ${esc(a.state?.energy ?? "—")}</div>
          <div><span class="agent-state-label">Goals:</span> ${(a.state?.goals || []).map((g) => esc(g)).join(", ") || "—"}</div>
        </div>
      </div>

      ${agentObservability ? `
        <div class="card">
          <h3 class="card-title">Observability</h3>
          <div class="fact-grid">
            <div><span class="agent-state-label">Tick tokens:</span> ${agentObservability.tokenUsage?.tickTokens ?? 0}</div>
            <div><span class="agent-state-label">Hour tokens:</span> ${agentObservability.tokenUsage?.hourTokens ?? 0}</div>
            <div><span class="agent-state-label">Lifetime tokens:</span> ${agentObservability.tokenUsage?.lifetimeTokens ?? 0}</div>
            <div><span class="agent-state-label">Requests:</span> ${agentObservability.tokenUsage?.lifetimeRequests ?? 0}</div>
            <div><span class="agent-state-label">Avg latency:</span> ${Number(agentObservability.latency?.avgMs ?? 0).toFixed(1)}ms</div>
            <div><span class="agent-state-label">Max latency:</span> ${Number(agentObservability.latency?.maxMs ?? 0).toFixed(1)}ms</div>
            ${agentObservability.storage ? `<div><span class="agent-state-label">Storage:</span> ${agentObservability.storage.estimatedBytes} bytes</div>` : ""}
            ${agentObservability.graph ? `<div><span class="agent-state-label">Relationships:</span> ${agentObservability.graph.relationships} (avg ${agentObservability.graph.averageStrength})</div>` : ""}
          </div>
        </div>
      ` : ""}

      ${agentMemories !== null ? `
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Memories</h3>
            <span class="badge">${agentMemories.length}</span>
          </div>
          ${pageOf("memories", agentMemories).map((m) => `
            <div class="memory-item" data-type="${esc(m.type)}">
              <div class="memory-meta">Tick ${esc(m.tick)} &middot; ${esc(m.type)}${m.importance ? ` &middot; importance: ${esc(m.importance)}` : ""}</div>
              <div class="memory-content">${esc(m.content)}</div>
            </div>
          `).join("")}
          ${renderPager("memories", agentMemories.length)}
          ${agentMemories.length === 0 ? "<div class='empty-state'><div class='empty-state-text'>No memories stored.</div></div>" : ""}
        </div>
      ` : ""}

      ${agentRelationships !== null ? `
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Relationships</h3>
            <span class="badge">${agentRelationships.length}</span>
          </div>
          ${pageOf("relationships", agentRelationships).map((r) => `
            <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border);font-size:13px">
              ${person(r.from === a.id ? r.to : r.from, `relationship-${r.type}`)}
              <span style="color:var(--text-muted)">${esc(r.type)}</span>
              <span>strength: ${r.strength.toFixed(2)}</span>
            </div>
          `).join("")}
          ${renderPager("relationships", agentRelationships.length)}
          ${agentRelationships.length === 0 ? "<div class='empty-state'><div class='empty-state-text'>No relationships.</div></div>" : ""}
        </div>
      ` : ""}

      ${agentSnapshots !== null ? `
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">State History</h3>
            <span class="badge">${agentSnapshots.length}</span>
          </div>
          ${agentSnapshots.map((s) => `
            <div style="padding:8px 0;border-bottom:1px solid var(--border);font-size:13px">
              <div class="memory-meta">Tick ${s.tick} &middot; ${new Date(s.timestamp).toLocaleString()}</div>
              <div>Mood: ${esc(s.state.mood)} &middot; Energy: ${esc(s.state.energy)}</div>
            </div>
          `).join("")}
          ${agentSnapshots.length === 0 ? "<div class='empty-state'><div class='empty-state-text'>No snapshots.</div></div>" : ""}
        </div>
      ` : ""}
    `;
  }

  function renderEvents() {
    return `
      <h1 class="section-title" id="page-title">Event Log</h1>
      <div class="filters">
        <input class="filter-input" id="filter-type" aria-label="Event type" placeholder="Filter by type..." value="${esc(state.eventTypeFilter)}">
        <input class="filter-input" id="filter-agent" aria-label="Agent ID" placeholder="Filter by agent ID..." value="${esc(state.eventAgentFilter)}">
        <button class="btn btn-sm" id="filter-apply">Apply</button>
        <button class="btn btn-sm btn-quiet" id="filter-clear">Clear</button>
      </div>
      <div class="card">
        <div class="event-list">
          ${pageOf("events", state.events).map((event) => renderEventRow(event, { log: true })).join("")}
          ${renderPager("events", state.events.length, state.moreEvents)}
          ${state.events.length === 0 ? '<div class="empty-state"><div class="empty-state-text">No events match the current filters.</div></div>' : ""}
        </div>
      </div>
    `;
  }

  /** A sentence for everyone. The log adds what is needed to filter it and to find an error. */
  function renderEventRow(event, { log = false } = {}) {
    const { actionType, actionId } = event.payload || {};
    const isAction = String(event.type).startsWith("action:");
    return `
      <div class="event-row">
        <span class="event-tick">${log ? formatSimTime(event) : `T${esc(event.tick)}`}</span>
        <span class="event-text">${sentenceOf(event)}</span>
        ${log ? `<span class="event-type">${esc(event.type)}</span>` : ""}
        ${whyButton(isAction && actionId, `${agentName(event.agentId)}, ${actionType}, ${formatSimTime(event)}`)}
      </div>
    `;
  }

  // ── Sentences ──────────────────────────────────────────────────────
  let named = { agents: null, names: new Map() };

  /** The names of the agents on screen. Two with the same name are told apart by their IDs. */
  function agentNames() {
    if (named.agents === state.agents) return named.names;
    const times = new Map();
    for (const { name } of state.agents) times.set(name, (times.get(name) ?? 0) + 1);
    const names = new Map(state.agents.map(({ id, name }) => [id, !name ? id : times.get(name) > 1 ? `${name} (${id})` : name]));
    named = { agents: state.agents, names };
    return names;
  }

  const agentName = (id) => agentNames().get(id) ?? id ?? "";

  /** The name of an agent, that opens it. `place` tells apart the names of the same agent on a page. */
  function person(id, place = "") {
    if (!agentNames().has(id)) return `<span class="event-agent">${esc(id || "Someone")}</span>`;
    return `<button class="event-agent name-button" data-agent="${esc(id)}" data-place="${esc(place)}">${esc(agentName(id))}</button>`;
  }

  const people = (ids) => (ids.length > 3 ? plural(ids.length, "agent") : ids.map(agentName).join(", "));
  const TEXT_LENGTH = 200;

  /** The words in a value of an event. Agents may send what they say as JSON. */
  function wordsOf(value) {
    if (value == null || value === "") return "";
    const text = typeof value === "string" ? value : value.content ?? value.text ?? value.summary ?? value.description;
    if (typeof text === "string") return text.length > 1 && text.startsWith('"') && text.endsWith('"') ? text.slice(1, -1) : text;
    return JSON.stringify(value);
  }

  const quoted = (value) => `<q>${esc(short(wordsOf(value), TEXT_LENGTH))}</q>`;
  const because = (reason) => (reason ? `: ${esc(short(String(reason).replaceAll("_", " "), TEXT_LENGTH))}` : "");

  const DID = { speak: "said", interact: "acted:", observe: "observed:", perceive: "noticed:", finish: "ended the turn:" };
  const DID_WITHOUT_WORDS = { speak: "said something", interact: "acted", observe: "looked around", perceive: "noticed something", finish: "ended the turn" };

  function actionSentence(who, { actionType, payload }) {
    if (actionType === "tool_call") {
      // Without a gate the engine logs what the tools answered, and not which ones they were.
      const count = payload?.toolResults?.length ?? 1;
      const words = wordsOf(payload?.summary);
      return `${who} used ${esc(payload?.toolName ?? (count > 1 ? `${count} tools` : "a tool"))}${words ? `: ${quoted(words)}` : ""}`;
    }
    if (!wordsOf(payload)) return `${who} ${DID_WITHOUT_WORDS[actionType] ?? esc(actionType)}`;
    return `${who} ${DID[actionType] ?? `${esc(actionType)}:`} ${quoted(payload)}`;
  }

  /** An action with this verdict may have taken effect all the same: a world can judge without blocking. */
  const VERDICTS = { blocked: "Verdict: blocked", warned: "Verdict: warned", undecided: "No verdict" };

  function interventionSentence({ interventionId, cause, publicEvent, privateMessage, entityState, rulesPatch }) {
    const value = (one) => esc(short(typeof one === "string" ? one : JSON.stringify(one) ?? "nothing", 60));
    const effects = [
      publicEvent && (publicEvent.cancelled ? "its announcement was cancelled" : `${plural(publicEvent.recipients.length, "agent")} ${publicEvent.recipients.length === 1 ? "was" : "were"} told ${quoted(publicEvent.text)}`),
      privateMessage && `a private message went to ${esc(people(privateMessage.recipients))}`,
      ...(entityState ?? []).map(({ entityId, before, after }) =>
        `${esc(entityId)} changed: ${Object.keys(after).map((key) => `${esc(key)} from ${value(before[key])} to ${value(after[key])}`).join(", ")}`),
      rulesPatch?.added.length > 0 && `${rulesPatch.added.length === 1 ? "new rule" : "new rules"}: ${esc(listed(rulesPatch.added))}`,
      rulesPatch?.removed.length > 0 && `${rulesPatch.removed.length === 1 ? "rule removed" : "rules removed"}: ${esc(listed(rulesPatch.removed))}`,
    ].filter(Boolean);
    return `Intervention <strong>${esc(interventionId)}</strong>${cause ? ` by ${esc(cause)}` : ""}${effects.length > 0 ? `: ${effects.join("; ")}` : ""}`;
  }

  const wasTold = (what) => (who, { requestedBy, reason }) =>
    `${who} ${what}${requestedBy && requestedBy !== "host" ? ` by ${esc(agentName(requestedBy))}` : ""}${because(reason)}`;

  /** What each kind of event says. One that is not here is shown as it was logged. */
  const SENTENCES = {
    "intervention:applied": (_who, payload) => interventionSentence(payload),
    "intervention:failed": (_who, { interventionId, error }) => `Intervention <strong>${esc(interventionId)}</strong> could not be applied${because(error)}`,
    "agent:pause": wasTold("was paused"),
    "agent:paused": wasTold("was paused"),
    "agent:resume": wasTold("was resumed"),
    "agent:resumed": wasTold("was resumed"),
    "agent:stop": wasTold("was stopped"),
    "agent:stopped": wasTold("was stopped"),
    "agent:error": (who, { error }) => `${who} could not finish the turn${because(error)}`,
    "agent:promoted": (who, { reason, untilTick }) => `${who} has a stronger model until tick ${esc(untilTick)}${because(reason)}`,
    "agent:promotion-refused": (who, { refusedBecause }) => `${who} did not get a stronger model${because(refusedBecause)}`,
    "agent:promotion-ended": (who, { reason }) => `${who} is back to the usual model${because(reason && `no more ${reason}`)}`,
    "budget:exhausted": (who, { reason }) => `${who} has no tokens left for this turn${because(reason)}`,
    "action:invalid": (who, { reason }) => `${who} gave an answer that cannot be used${because(reason)}`,
    "action:repaired": (who, { reason }) => `${who} corrected an answer that could not be used${because(reason)}`,
    "memory:write-failed": (who, { errors }) => `${who} has actions that were not saved${because(errors?.join(", "))}`,
    "memory:projection-failed": (who, { errors }) => `${who} has actions that searches will not find${because(errors?.join(", "))}`,
    "message:expired": (who, { from, reason }) => `${who} did not read a message from ${esc(agentName(from))}${because(reason)}`,
    "tool:repeated": (who, { tool }) => `${who} asked again for ${esc(tool)} and got the answer already known`,
    "tool:not_recorded": (who, { tool }) => `${who} asked for ${esc(tool)}, which has no recorded answer`,
    "tool:not_retried": (who, { tool }) => `${who} did not use ${esc(tool)} again, because nobody knows if it worked`,
    "tool:uncertain": (who, { tool, error }) => `${who} used ${esc(tool)}, and nobody knows if it worked${because(error)}`,
    "plugin:error": (_who, { plugin, hook, error }) => `Plugin ${esc(plugin)} failed in ${esc(hook)}${because(error)}`,
    "world:failed": (_who, { error }) => `The run ended with an error${because(error)}`,
  };

  function sentenceOf(event) {
    const { type, agentId, seq } = event;
    const payload = event.payload && typeof event.payload === "object" ? event.payload : null;
    const who = person(agentId, `event-${seq}`);
    if (payload && Object.hasOwn(SENTENCES, type)) return SENTENCES[type](who, payload);
    if (payload?.actionType) {
      const verdict = VERDICTS[payload.verdict] ?? VERDICTS[String(type).replace("action:", "")];
      return `${actionSentence(who, payload)}${verdict ? ` <span class="event-note">${verdict}${/^no verdict/i.test(payload.reason) ? "" : because(payload.reason)}</span>` : ""}`;
    }
    const raw = typeof event.payload === "string" ? event.payload : JSON.stringify(event.payload) ?? "";
    return `${who} <span class="event-note">${esc(type)} ${esc(raw.slice(0, TEXT_LENGTH))}</span>`;
  }

  // ── Why did they act? ──────────────────────────────────────────────
  // What the journal recorded: nothing here is computed again or guessed.
  function whyButton(actionId, about) {
    return actionId ? `<button class="btn btn-sm btn-quiet why-button" data-why="${esc(actionId)}" aria-label="Why? ${esc(about)}">Why?</button>` : "";
  }

  async function loadWhy(actionId) {
    const question = state.why = { actionId, answer: null, error: null };
    render();
    try {
      const answer = await askRun(`/actions/why?actionId=${encodeURIComponent(actionId)}`);
      if (answer.error) question.error = answer.error;
      else question.answer = answer;
    } catch (err) {
      question.error = err && err.message ? err.message : String(err);
    }
    // Another one may have been opened in the meantime.
    if (state.why === question) render();
  }

  function renderWhy() {
    const { actionId, answer: a, error } = state.why;
    const text = (value) => {
      if (value === undefined) return "(not recorded)";
      return typeof value === "string" ? wordsOf(value) : JSON.stringify(value);
    };
    if (error) return `<div class="card"><div class="empty-state"><div class="empty-state-text">${esc(error)}</div></div></div>`;
    // Until this one comes, the last one that was open is still here.
    if (!a || actionId !== state.panel.id) return `<div class="card">Loading ${esc(state.panel.id)}...</div>`;
    const card = (id, title, body, empty) => `
      <div class="card" id="why-${id}">
        <div class="card-header"><h3 class="card-title">${title}</h3></div>
        ${body || `<div class="empty-state-text">${empty}</div>`}
      </div>`;
    const row = (what, content, extra = "") => `
      <div class="event-row">
        <span class="event-type">${esc(what)}</span>
        <span class="event-payload">${esc(content)}</span>
        ${extra}
      </div>`;
    const source = (item) => `T${item.tick} ${agentName(item.from)}`;
    const mark = (item) => a.respondsTo && item.id === a.respondsTo.stimulusId
      ? `<span class="badge">${a.respondsTo.stated ? "it answers this" : "strongest, taken as the cause"}</span>` : "";
    const { cost, effects, outcome } = a;
    return `
      <div class="section-subtitle">Only what was recorded: what was in front of the agent, not what the model was thinking.</div>
      ${card("action", `Tick ${esc(a.tick)}`, `<p>${a.payload === undefined ? `${person(a.agentId, "why")} ${esc(a.actionType)}: (not recorded)` : actionSentence(person(a.agentId, "why"), a)}</p>`)}
      ${card("read", "1. What it read", pageOf("whyRead", a.read).map((item) => row(source(item), text(item.content), mark(item) + whyButton(item.actionId, source(item)))).join("")
        + renderPager("whyRead", a.read.length), "Nothing new: it acted on its own initiative.")}
      ${card("missed", "2. What did not reach it", pageOf("whyMissed", a.missed).map((item) => row(source(item), item.reason.replaceAll("_", " "), whyButton(item.actionId, source(item)))).join("")
        + renderPager("whyMissed", a.missed.length), "Nothing.")}
      ${card("rules", "3. Rules and verdict", row(outcome.tookEffect ? "took effect" : "blocked", [outcome.verdict?.replaceAll("_", " "), outcome.reason, outcome.suggestion].filter(Boolean).join(" - "))
        + a.rules.map((rule) => row(rule.id, [rule.enforcement, rule.instruction].filter(Boolean).join(": "))).join(""))}
      ${card("effects", "4. What followed", effects.tools.map((tool) => row(tool.tool, tool.failed ? `failed: ${text(tool.error)}` : `${text(tool.input)} -> ${text(tool.result)}`)).join("")
        + effects.messages.map((message) => row(`to ${message.to.slice(0, 10).map(agentName).join(", ")}${message.to.length > 10 ? ` and ${message.to.length - 10} more` : ""}`, text(message.content))).join(""),
        outcome.tookEffect ? "Nobody noticed it." : "Nothing: it was blocked.")}
      ${card("changes", "Changed by the end of the tick, also by others", a.changedInTick.map((change) => row(change.id, change.values ? JSON.stringify(change.values).slice(0, 300) : change.changes.join(", "))).join(""), "Nothing.")}
      ${card("cost", "Cost of the turn", row(cost.models.join(", ") || "no model", `${cost.requests} ${cost.requests === 1 ? "request" : "requests"}, ${cost.cached} from the cache, ${cost.inputTokens} tokens read, ${cost.outputTokens} written, ${cost.durationMs} ms`))}
    `;
  }

  function sortEventsNewestFirst(events) {
    events.sort((a, b) => compareTimelineEvent(b, a));
  }

  function compareTimelineEvent(a, b) {
    const tickDiff = (a.tick || 0) - (b.tick || 0);
    if (tickDiff !== 0) return tickDiff;

    const offsetDiff = timelineOffset(a.metadata) - timelineOffset(b.metadata);
    if (offsetDiff !== 0) return offsetDiff;

    const seqDiff = ((a.metadata && a.metadata.tickSequence) || 0) - ((b.metadata && b.metadata.tickSequence) || 0);
    if (seqDiff !== 0) return seqDiff;

    return String(a.timestamp || "").localeCompare(String(b.timestamp || ""));
  }

  function timelineOffset(metadata) {
    if (!metadata) return 0;
    if (typeof metadata.actionAtOffsetMs === "number") return metadata.actionAtOffsetMs;
    if (typeof metadata.simulatedAtOffsetMs === "number") return metadata.simulatedAtOffsetMs;
    if (typeof metadata.intraTickMs === "number") return metadata.intraTickMs;
    return 0;
  }

  function formatSimTime(event) {
    const offset = timelineOffset(event.metadata);
    return offset > 0 ? `T${event.tick}+${Math.round(offset)}ms` : `T${event.tick}`;
  }

  function renderPerceptionPage() {
    const p = state.perception;
    const status = p.status;
    const enabled = !!status?.enabled;
    const tickLabel = p.tick != null ? `tick ${p.tick}` : "no tick yet";
    const loading = p.loading;

    const banner = !status
      ? `<div class="card">${p.error ? esc(p.error) : "Connecting..."}</div>`
      : enabled
        ? `<div class="card" style="border-left:3px solid #3fb950">
            <h2 class="card-title" style="margin-bottom:6px">Perception layer is ON</h2>
            <div style="font-size:13px;color:var(--text-muted)">
              Mode: <code>${esc(status.mode || "perception")}</code> &middot;
              Topic window: ${status.topicWindowTicks ?? 5} ticks &middot;
              Default senses: ${status.defaultSenses ? status.defaultSenses.length : 0}
              &middot; ${esc(tickLabel)}
            </div>
          </div>`
        : `<div class="card" style="border-left:3px solid #d29922">
            <h2 class="card-title" style="margin-bottom:6px">Perception layer is OFF (legacy mode)</h2>
            <div style="font-size:13px;color:var(--text-muted)">
              Set <code>WorldConfig.interaction.mode = "perception"</code> to enable the realistic-simulation primitives.
            </div>
          </div>`;

    const stimuliRows = (p.stimuli || []).slice(0, 50).map((s) => {
      const sourceLabel = s.source?.kind && s.source?.id ? `${esc(s.source.kind)}:${esc(s.source.id)}` : "?";
      const textRaw = typeof s.payload === "string"
        ? s.payload
        : (s.payload && typeof s.payload === "object" && typeof s.payload.text === "string"
          ? s.payload.text
          : JSON.stringify(s.payload ?? {}));
      const text = textRaw && textRaw.length > 80 ? textRaw.slice(0, 80) + "..." : textRaw;
      return `<tr>
        <td><code>${esc(s.kind)}</code></td>
        <td><code>${esc(s.channel)}</code></td>
        <td>${sourceLabel}</td>
        <td>${(s.intensity ?? 0).toFixed(2)}</td>
        <td>${s.topicId ? `<code>${esc(String(s.topicId).slice(0, 14))}</code>` : "<span class=\"muted\">—</span>"}</td>
        <td style="color:var(--text-muted)">${esc(text || "")}</td>
      </tr>`;
    }).join("");

    const stimuliSection = `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
          <h2 class="card-title">Stimuli on this tick</h2>
          <div style="font-size:12px;color:var(--text-muted)">${(p.stimuli || []).length} total</div>
        </div>
        ${(p.stimuli || []).length === 0
          ? '<div class="empty-state"><div class="empty-state-text">No stimuli emitted yet.</div></div>'
          : `<div class="scroll-x" ${scrolls("Stimuli on this tick")}><table class="data-table">
              <thead>
                <tr><th>Kind</th><th>Channel</th><th>Source</th><th>Intensity</th><th>Topic</th><th>Payload</th></tr>
              </thead>
              <tbody>${stimuliRows}</tbody>
            </table></div>`}
      </div>`;

    const topicsRows = pageOf("topics", p.topics || []).map((t) => `
      <tr>
        <td><code>${esc(String(t.id).slice(0, 16))}</code></td>
        <td>${esc(t.label || "")}</td>
        <td>${t.startTick} → ${t.lastTick}</td>
        <td>${t.participants ? t.participants.length : 0}</td>
        <td>${t.stimulusCount}</td>
      </tr>
    `).join("");

    const topicsSection = `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
          <h2 class="card-title">Open topics</h2>
          <div style="font-size:12px;color:var(--text-muted)">${(p.topics || []).length} active</div>
        </div>
        ${(p.topics || []).length === 0
          ? '<div class="empty-state"><div class="empty-state-text">No active topics.</div></div>'
          : `<div class="scroll-x" ${scrolls("Open topics")}><table class="data-table">
              <thead><tr><th>ID</th><th>Label</th><th>Window</th><th>Participants</th><th>Stimuli</th></tr></thead>
              <tbody>${topicsRows}</tbody>
            </table></div>${renderPager("topics", p.topics.length)}`}
      </div>`;

    // Suggestions. Any other id can be typed.
    const agentOptions = state.agents.slice(0, PAGE_ROWS).map((a) =>
      `<option value="${esc(a.id)}">${esc(a.name || a.id)}</option>`
    ).join("");

    const perceptsRows = pageOf("percepts", p.percepts || []).map((pp) => {
      const fromLabel = pp.from?.kind && pp.from?.id ? `${esc(pp.from.kind)}:${esc(pp.from.id)}` : "?";
      const intel = pp.intelligibility != null ? (pp.intelligibility * 100).toFixed(0) + "%" : "—";
      const text = typeof pp.payload === "string"
        ? pp.payload
        : (pp.payload && typeof pp.payload === "object" && typeof pp.payload.text === "string"
          ? pp.payload.text
          : JSON.stringify(pp.payload ?? {}));
      const trimmed = text && text.length > 80 ? text.slice(0, 80) + "..." : text;
      return `<tr>
        <td><code>${esc(pp.kind)}</code></td>
        <td><code>${esc(pp.via)}</code></td>
        <td>${fromLabel}</td>
        <td>${(pp.distanceKm ?? 0).toFixed(3)} km</td>
        <td>${(pp.perceivedIntensity ?? 0).toFixed(2)}</td>
        <td>${intel}</td>
        <td>${pp.topicId ? `<code>${esc(String(pp.topicId).slice(0, 14))}</code>` : "<span class=\"muted\">—</span>"}</td>
        <td style="color:var(--text-muted)">${esc(trimmed || "")}</td>
      </tr>`;
    }).join("");

    const needBars = (p.needs || []).map((n) => {
      const value = Math.max(0, Math.min(1, n.value));
      const activation = n.activationThreshold ?? 0.5;
      const critical = n.criticalThreshold ?? 0.9;
      const color = value >= critical ? "#f85149" : value >= activation ? "#d29922" : "#58a6ff";
      const pct = (value * 100).toFixed(0);
      return `
        <div class="need-bar" style="margin-bottom:8px">
          <div style="display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px">
            <span><strong>${esc(n.label || n.id)}</strong>${n.active ? ' <span class="badge">active</span>' : ""}</span>
            <span>${pct}%</span>
          </div>
          <div style="background:var(--bg);height:8px;border-radius:4px;overflow:hidden;position:relative">
            <div style="background:${color};width:${pct}%;height:100%"></div>
            <div style="position:absolute;left:${(activation * 100).toFixed(0)}%;top:0;bottom:0;width:1px;background:#8b949e"></div>
            <div style="position:absolute;left:${(critical * 100).toFixed(0)}%;top:0;bottom:0;width:1px;background:#f85149"></div>
          </div>
        </div>`;
    }).join("");

    const agentDetail = !state.perception.agentId
      ? `<div class="card"><div class="empty-state"><div class="empty-state-text">Select an agent to inspect their percepts and needs.</div></div></div>`
      : `<div class="perception-grid">
          <div class="card">
            <h2 class="card-title" style="margin-bottom:8px">Attended percepts</h2>
            ${(p.percepts || []).length === 0
              ? '<div class="empty-state"><div class="empty-state-text">No percepts above the floor on this tick.</div></div>'
              : `<div class="scroll-x" ${scrolls("Attended percepts")}><table class="data-table">
                  <thead><tr><th>Kind</th><th>Via</th><th>From</th><th>Distance</th><th>Intensity</th><th>Lang</th><th>Topic</th><th>Content</th></tr></thead>
                  <tbody>${perceptsRows}</tbody>
                </table></div>${renderPager("percepts", p.percepts.length)}`}
          </div>
          <div class="card">
            <h2 class="card-title" style="margin-bottom:8px">Active needs</h2>
            ${(p.needs || []).length === 0
              ? '<div class="empty-state"><div class="empty-state-text">This agent has no needs configured.</div></div>'
              : needBars}
          </div>
        </div>`;

    return `
      <h1 class="section-title" id="page-title">Perception</h1>
      ${banner}
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
          <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
            <label for="perception-agent" style="font-size:13px;color:var(--text-muted)">Inspect agent:</label>
            <input id="perception-agent" class="filter-input" list="perception-agents" placeholder="Agent ID" value="${esc(state.perception.agentId)}">
            <datalist id="perception-agents">${agentOptions}</datalist>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            ${loading ? '<span style="color:var(--text-muted);font-size:12px">loading…</span>' : ""}
            <button class="btn" id="perception-refresh">Refresh</button>
          </div>
        </div>
      </div>
      ${stimuliSection}
      ${topicsSection}
      ${agentDetail}
    `;
  }

  function renderGraphPage() {
    if (!state.capabilities?.stores?.graph?.connected) {
      return renderStoreRequired("graph", "Relationships");
    }
    return `
      <h1 class="section-title" id="page-title">Relationship Graph</h1>
      <div class="section-subtitle">Force-directed visualization of agent relationships</div>
      ${state.graph ? graphLegend() : ""}
      <div class="graph-container" id="graph-canvas">
        ${!state.graph ? '<div class="empty-state"><div class="empty-state-text">Loading graph...</div></div>' : ""}
      </div>
      ${state.graph ? `<div style="margin-top:12px;font-size:13px;color:var(--text-muted)">${plural(state.graph.nodes.length, "agent")} &middot; ${plural(state.graph.relationships.length, "relationship")}</div>
      ${chartValues("graph", "Relationship Graph", graphValues)}` : ""}
    `;
  }

  function renderConversations() {
    if (!state.capabilities?.stores?.persistence?.connected) {
      return renderStoreRequired("persistence", "Conversations");
    }
    return `
      <h1 class="section-title" id="page-title">Conversations</h1>
      <div class="section-subtitle">Recorded agent conversations from PersistenceStore</div>
      <div id="conversations-container">
        <div class="empty-state"><div class="empty-state-text">Loading conversations...</div></div>
      </div>
    `;
  }

  function renderSearch() {
    if (!state.capabilities?.stores?.vector?.connected) {
      return renderStoreRequired("vector", "Semantic Search");
    }
    return `
      <h1 class="section-title" id="page-title">Semantic Search</h1>
      <div class="section-subtitle">Search agent memories by meaning using vector similarity</div>
      <div class="filters">
        <input class="filter-input" id="search-query" aria-label="Search query" placeholder="Enter search query..." style="flex:1">
        <input class="filter-input" id="search-agent" aria-label="Agent ID, optional" placeholder="Agent ID (optional)" style="width:200px">
        <button class="btn" id="search-btn">Search</button>
      </div>
      <div id="search-results" aria-live="polite"></div>
    `;
  }

  function renderWorldRunsPage() {
    const runs = state.worldRuns || [];
    const selected = state.selectedCompareRuns;
    const status = (r) => r.error !== undefined
      ? `<span class="status status-stopped">failed</span>` : `<span class="status status-${esc(r.status)}">${esc(r.status)}</span>`;
    const choice = ({ runId }) => (selected.includes(runId) ? `Selected (${selected.indexOf(runId) + 1})` : "Select");
    return `
      <h1 class="section-title" id="page-title">World Runs</h1>
      <div class="section-subtitle">Go back to a tick, change something, and compare what happens</div>
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Recent Runs</h2>
          <button class="btn btn-sm" id="worlds-refresh">Refresh</button>
        </div>
        <div class="event-list">
          ${pageOf("runs", runs).map((r) => `
            <div class="event-row" data-run="${esc(r.runId)}">
              <span class="event-type">${esc(r.worldId)}</span>
              <span class="event-agent">${esc(r.runId.slice(0, 8))}</span>
              <span class="event-payload">${status(r)} tick ${esc(r.tick)} · actions ${esc(r.totalActions)}${r.branch ? ` · ${esc(r.branch.name)}, from ${esc(r.branch.runId.slice(0, 8))} after tick ${esc(r.branch.afterTick)}` : ""}${r.error ? `<br>${esc(r.error)}` : ""}</span>
              ${r.runId === state.world?.runId ? '<span class="badge">On screen</span>' : `<button class="btn btn-sm" data-open-run="${esc(r.runId)}" data-world="${esc(r.worldId)}" aria-label="Open run ${esc(r.runId.slice(0, 8))}">Open</button>`}
              ${r.canBranch ? `<button class="btn btn-sm" data-branch-run="${esc(r.runId)}" aria-label="Branch run ${esc(r.runId.slice(0, 8))}">Branch</button>` : ""}
              <button class="btn btn-sm" data-compare-run="${esc(r.runId)}" aria-label="${choice(r)} run ${esc(r.runId.slice(0, 8))}">${choice(r)}</button>
            </div>
          `).join("")}
          ${renderPager("runs", runs.length)}
          ${runs.length === 0 ? '<div class="empty-state"><div class="empty-state-text">No run history available yet.</div></div>' : ""}
        </div>
      </div>
      ${state.branch ? renderBranchForm(runs.find((r) => r.runId === state.branch.runId)) : ""}
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Compare Runs</h2>
          <span>
            <button class="btn btn-sm" id="compare-start" ${selected.length < 2 ? "disabled" : ""}>Compare</button>
            <button class="btn btn-sm" id="compare-export" ${state.compare ? "" : "disabled"}>Download</button>
            <button class="btn btn-sm btn-quiet" id="compare-clear">Clear</button>
          </span>
        </div>
        <div id="compare-results">
          ${state.compareError ? `<div class="empty-state-text" role="alert">${esc(state.compareError)}</div>` : ""}
          ${state.compare ? renderComparison(state.compare)
            : '<div class="empty-state"><div class="empty-state-text">Select two runs or more, then Compare. The first is the one the others are compared with.</div></div>'}
        </div>
      </div>
    `;
  }

  const BRANCH_CHANGES = {
    nothing: "Nothing: a control",
    publicEvent: "Everyone is told something",
    privateMessage: "Some agents get a message",
    entityState: "An entity changes",
  };

  function renderBranchForm(run) {
    const { change, error, starting } = state.branch;
    const field = (id, label, attributes) => `<label for="${id}">${label}</label><input class="filter-input" id="${id}" ${attributes}>`;
    return `
      <div class="card" id="branch-form">
        <div class="card-header"><h2 class="card-title">Branch ${esc(state.branch.runId.slice(0, 8))}</h2></div>
        <div class="section-subtitle">The branch repeats the run up to a tick, without calling the model. From the next one it goes on for real, with the model and the key of the run.</div>
        <div class="form-grid">
          ${field("branch-tick", "Last tick in common", `inputmode="numeric" value="${Math.max(0, (run?.tick || 1) - 1)}"`)}
          <label for="branch-change">What changes then</label>
          <select class="filter-select" id="branch-change">${Object.entries(BRANCH_CHANGES).map(([id, label]) => `<option value="${id}" ${id === change ? "selected" : ""}>${label}</option>`).join("")}</select>
          ${change === "privateMessage" ? field("branch-to", "To", `placeholder="Agent IDs, separated by commas"`) : ""}
          ${change === "publicEvent" || change === "privateMessage" ? field("branch-text", "Text", `placeholder="The well is closed"`) : ""}
          ${change === "entityState" ? field("branch-entity", "Entity", `placeholder="Its ID"`) + field("branch-state", "New values", `placeholder='{"open": false}'`) : ""}
          ${field("branch-name", "Name", `placeholder="Optional"`)}
          ${field("branch-replicas", "Replicas", `inputmode="numeric" value="1"`)}
        </div>
        ${error ? `<div id="branch-error" role="alert" style="color:var(--red);margin-top:8px">${esc(error)}</div>` : ""}
        <div style="margin-top:12px">
          <button class="btn btn-primary" id="branch-start" ${starting ? "disabled" : ""}>${starting ? "Starting..." : "Start"}</button>
          <button class="btn btn-quiet" id="branch-cancel">Cancel</button>
        </div>
      </div>
    `;
  }

  async function startBranch() {
    const value = (id) => document.getElementById(id)?.value.trim() || "";
    const { runId, change } = state.branch;
    const fail = (error) => {
      if (state.branch) Object.assign(state.branch, { error, starting: false });
      render();
    };
    const intervention = {};
    if (change === "publicEvent") intervention.publicEvent = { text: value("branch-text") };
    if (change === "privateMessage") {
      intervention.privateMessage = { to: value("branch-to").split(",").map((id) => id.trim()).filter(Boolean), text: value("branch-text") };
    }
    if (change === "entityState") {
      try {
        intervention.entityState = { [value("branch-entity")]: JSON.parse(value("branch-state")) };
      } catch {
        fail('The new values must be JSON, such as {"open": false}.');
        return;
      }
    }
    const body = {
      afterTick: Number(value("branch-tick") || NaN), replicas: Number(value("branch-replicas") || 1), name: value("branch-name"),
      ...(change === "nothing" ? {} : { intervention }),
    };
    state.branch.starting = true;
    render();
    try {
      const answer = await api(`/branch?runId=${encodeURIComponent(runId)}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      if (answer.error) {
        fail(answer.error);
        return;
      }
      // Ready to be compared when they end.
      state.selectedCompareRuns = [...new Set([runId, ...state.selectedCompareRuns, ...answer.runIds])];
      state.branch = null;
      await loadWorlds();
    } catch (err) {
      fail(err && err.message ? err.message : String(err));
    }
  }

  const compareQuery = () => `runId=${encodeURIComponent(state.selectedCompareRuns.join(","))}`;

  async function loadComparison() {
    state.compare = null;
    state.compareError = null;
    state.firstRow.compareTicks = 0;
    try {
      const answer = await api(`/compare?${compareQuery()}`);
      if (answer.error) state.compareError = answer.error;
      else state.compare = answer;
    } catch (err) {
      state.compareError = err && err.message ? err.message : String(err);
    }
    render();
  }

  function renderComparison({ comparison, leftOut, runs }) {
    const known = Object.fromEntries(runs.map((run) => [run.runId, run]));
    const nameOf = (runId) => `${esc(runId.slice(0, 8))}${known[runId]?.branch ? ` (${esc(known[runId].branch.name)})` : ""}`;
    const without = leftOut.map(({ runId, reason }) => `
      <div class="event-row" data-left-out="${esc(runId)}">
        <span class="status status-stopped">${known[runId]?.error !== undefined ? "failed" : "left out"}</span>
        <span class="event-agent">${nameOf(runId)}</span><span class="event-payload">${esc(reason)}</span>
      </div>`).join("");
    if (!comparison) return `${without}<div class="empty-state-text">Fewer than two runs can be compared.</div>`;
    const metric = comparison.metrics[state.compareMetric] ? state.compareMetric : "actions";
    const { byTick } = comparison.metrics[metric];
    const number = (value) => value === undefined || value === null ? "-" : Math.round(value * 100) / 100;
    const ticks = Array.from({ length: comparison.untilTick + 1 }, (_, tick) => tick);
    const cause = ({ type, subject, first, here }) => {
      const text = (fact) => fact ? JSON.stringify(fact.content || fact.facts).slice(0, 200) : "nothing";
      return `${esc(type)}${subject ? ` of ${esc(subject)}` : ""}<br>first run: ${esc(text(first))}<br>this run: ${esc(text(here))}`;
    };
    return `
      ${without}
      ${comparison.warnings.map((warning) => `<div class="event-payload">Note: ${esc(warning)}</div>`).join("")}
      ${comparison.runs.slice(1).map(({ runId, divergence }) => `
        <div class="event-row" data-divergence="${esc(runId)}">
          <span class="event-agent">${nameOf(runId)}</span>
          <span class="event-payload">${divergence ? `first difference at tick ${divergence.tick}: ${cause(divergence.cause)}` : "equal to the first run"}</span>
        </div>`).join("")}
      <div class="filters" style="margin-top:12px">
        <label for="compare-metric">Show</label>
        <select class="filter-select" id="compare-metric">${Object.keys(comparison.metrics).map((name) => `<option ${name === metric ? "selected" : ""}>${esc(name)}</option>`).join("")}</select>
      </div>
      <div class="scroll-x" ${scrolls("Values by tick")}><table class="compare-table">
        <thead><tr><th>Tick</th>${comparison.runs.map(({ runId }) => `<th>${nameOf(runId)}</th>`).join("")}</tr></thead>
        <tbody>
          ${pageOf("compareTicks", ticks).map((tick) => `
            <tr><td>${tick}</td>${comparison.runs.map(({ divergence }, i) => `<td${divergence?.tick === tick ? ' class="diverges" title="First difference"' : ""}>${number(byTick[i][tick])}</td>`).join("")}</tr>`).join("")}
        </tbody>
      </table></div>
      ${renderPager("compareTicks", ticks.length)}
      ${Object.entries(comparison.groups).map(([name, spreads]) => {
        const spread = spreads[metric];
        return spread ? `<div class="event-payload">${esc(name)}: ${spread.runs} ${spread.runs === 1 ? "run" : "runs"}, mean ${number(spread.mean)}, from ${number(spread.min)} to ${number(spread.max)}${typeof spread.standardDeviation === "number" ? `, standard deviation ${number(spread.standardDeviation)}` : ""}</div>` : "";
      }).join("")}
    `;
  }

  // ── Scenarios ──────────────────────────────────────────────────────
  async function loadScenarios() {
    try {
      state.scenarios = await api("/scenarios");
    } catch {
      state.scenarios = { presets: [], hasApiKey: false };
    }
    render();
  }

  function renderScenariosPage() {
    const data = state.scenarios;
    if (!data) return '<h1 class="section-title" id="page-title">Scenarios</h1><div>Loading...</div>';

    const presets = data.presets || [];
    const isRunning = isLive();

    return `
      <h1 class="section-title" id="page-title">Scenarios</h1>
      <div class="section-subtitle">Select a preset scenario or upload your own to start a simulation</div>

      ${!data.hasApiKey ? `
        <div class="card" style="border-color:var(--yellow)">
          <h2 class="card-title">LLM Configuration Required</h2>
          <div style="margin-top:8px;font-size:13px;color:var(--text-muted)">
            Set <code>OPENAI_API_KEY</code> or <code>OPENROUTER_API_KEY</code> to start simulations.
            For OpenRouter, optionally set <code>LLM_MODEL</code> (e.g. <code>anthropic/claude-3.5-sonnet</code>),
            <code>OPENROUTER_HTTP_REFERER</code>, and <code>OPENROUTER_APP_NAME</code>.
          </div>
        </div>
      ` : ""}

      ${isRunning ? `
        <div class="card" style="border-color:var(--green)">
          <div style="font-size:13px;color:var(--green)">${state.world.status === "paused"
            ? "A simulation is paused. Stop it from the side bar, or resume it and let it finish, before starting a new one."
            : "A simulation is running. Wait for it to finish, or stop it from the side bar, before starting a new one."}</div>
        </div>
      ` : ""}

      <div class="agent-grid">
        ${presets.map((p) => `
          <div class="agent-card scenario-card">
            <h2 class="agent-name">${esc(p.name)}</h2>
            <div style="font-size:13px;color:var(--text-muted);margin:8px 0">${esc(p.description)}</div>
            <div class="agent-state">
              <div class="agent-state-item"><span class="agent-state-label">Agents:</span> ${p.agentCount}</div>
              <div class="agent-state-item"><span class="agent-state-label">Ticks:</span> ${p.maxTicks}</div>
            </div>
            ${!isRunning && data.hasApiKey ? `<button class="btn" style="margin-top:12px;width:100%" data-start-scenario="${esc(p.id)}" aria-label="Start Simulation: ${esc(p.name)}">Start Simulation</button>` : ""}
          </div>
        `).join("")}
        ${presets.length === 0 ? `
          <div class="empty-state" style="grid-column:1/-1;padding:40px">
            <div class="empty-state-text">No preset scenarios available. Use the upload area to load a custom scenario JSON file.</div>
          </div>
        ` : ""}
      </div>

      ${!isRunning ? `
        <div class="card" style="margin-top:20px">
          <h2 class="card-title">Upload Custom Scenario</h2>
          <label class="scenario-upload" id="scenario-dropzone">
            <input type="file" class="visually-hidden" id="scenario-file" accept=".json">
            Drop a <strong>scenario.json</strong> file here or click to select
          </label>
          <div id="scenario-preview" aria-live="polite"></div>
        </div>
      ` : ""}
    `;
  }

  async function startScenario(presetId) {
    if (state.scenarioStarting) return;
    state.scenarioStarting = true;
    render();

    try {
      const result = await authFetch("/api/scenario/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ presetId }),
      }).then((r) => r.json());

      if (result.started) {
        navigate("dashboard", { worldId: result.worldId });
      } else {
        alert("Failed to start: " + (result.error || "Unknown error"));
      }
    } catch (err) {
      alert("Error starting scenario: " + err.message);
    } finally {
      state.scenarioStarting = false;
    }
  }

  async function startCustomScenario(scenario) {
    if (state.scenarioStarting) return;
    state.scenarioStarting = true;

    try {
      const result = await authFetch("/api/scenario/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario }),
      }).then((r) => r.json());

      if (result.started) {
        navigate("dashboard", { worldId: result.worldId });
      } else {
        alert("Failed to start: " + (result.error || "Unknown error"));
      }
    } catch (err) {
      alert("Error: " + err.message);
    } finally {
      state.scenarioStarting = false;
    }
  }

  // ── Report ─────────────────────────────────────────────────────────
  function liveReport() {
    const run = state.selectedRunId ? `?runId=${encodeURIComponent(state.selectedRunId)}` : "";
    return ofRun(api(`/worlds/${encodeURIComponent(state.selectedWorldId)}/report/live${run}`));
  }

  async function loadReport() {
    try {
      if (state.selectedWorldId) {
        const data = await liveReport();
        state.report = data.report || null;
        const runId = data.runId;
        state.reportRunId = runId || null;
        if (runId) {
          const runData = await ofRun(api(`/reports/${encodeURIComponent(runId)}`).catch(() => null));
          state.topics = runData?.topics || null;
        }
      } else {
        const data = await askRun("/report");
        if (data.ready === false) {
          state.report = null;
        } else {
          state.report = data;
        }
        state.reportRunId = null;
      }
    } catch {
      state.report = null;
    }
    render({ redraw: true });
  }

  function renderReportPage() {
    if (!state.report) {
      return `
        <h1 class="section-title" id="page-title">Simulation Report</h1>
        <div class="empty-state" style="padding:60px">
          <div class="empty-state-text">Report not available yet. The simulation must complete first.</div>
          <div style="margin-top:12px"><button class="btn" id="report-refresh">Refresh</button></div>
        </div>
      `;
    }

    const r = state.report;
    const s = r.summary;
    const subTab = state.reportSubTab || "overview";

    const tabs = [
      { id: "overview", label: "Overview" },
      { id: "network", label: "Network" },
      { id: "dialogue", label: "Dialogue" },
      { id: "shock", label: "Policy impact" },
      { id: "archetypes", label: "Archetypes" },
      { id: "narrative", label: "Narrative" },
    ];

    return `
      <div class="card-header" style="margin-bottom:8px">
        <h1 class="section-title" id="page-title" style="margin-bottom:0">Simulation Report</h1>
        <div style="display:flex;gap:8px">
          <button class="btn" id="report-refresh">Refresh</button>
          <button class="btn" id="report-download">Download JSON</button>
        </div>
      </div>
      <div class="section-subtitle">${esc(s.worldId)} &middot; ${(s.durationMs / 1000).toFixed(1)}s</div>

      <div class="report-subnav" role="group" aria-label="Sections of the report" style="display:flex;gap:6px;flex-wrap:wrap;margin:12px 0 16px">
        ${tabs.map((t) => `
          <button class="btn btn-sm ${subTab === t.id ? "btn-primary" : ""}" data-report-subtab="${t.id}" aria-pressed="${subTab === t.id}">${t.label}</button>
        `).join("")}
      </div>

      ${renderReportSubTab(subTab, r)}
    `;
  }

  function renderReportSubTab(subTab, r) {
    switch (subTab) {
      case "overview": return renderOverviewSubTab(r);
      case "network": return renderNetworkSubTab(r);
      case "dialogue": return renderDialogueSubTab(r);
      case "shock": return renderShockSubTab(r);
      case "archetypes": return renderArchetypesSubTab(r);
      case "narrative": return renderNarrativeSubTab();
      default: return renderOverviewSubTab(r);
    }
  }

  function exportButton(dataset, label) {
    if (!state.reportRunId) return "";
    return `<button class="btn btn-sm" data-export="${esc(dataset)}">Export ${esc(label)} CSV</button>`;
  }

  // A plain link could not carry the access token.
  const downloadCsv = (dataset) =>
    download(`/api/reports/${encodeURIComponent(state.reportRunId)}/export.csv?dataset=${encodeURIComponent(dataset)}`, `${dataset}.csv`);

  async function download(path, name) {
    const res = await authFetch(path);
    if (!res.ok) return;
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url;
    a.download = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") || "")?.[1] || name;
    a.click();
    URL.revokeObjectURL(url);
  }

  function renderOverviewSubTab(r) {
    const s = r.summary;
    const topTools = computeTopTools(r);
    const agents = reportAgents(r);
    return `
      <div class="stats-row">
        <div class="stat-card"><div class="stat-value">${s.totalTicks}</div><div class="stat-label">Ticks</div></div>
        <div class="stat-card"><div class="stat-value">${s.agentCount}</div><div class="stat-label">Agents</div></div>
        <div class="stat-card"><div class="stat-value">${s.totalActions}</div><div class="stat-label">Actions</div></div>
        <div class="stat-card"><div class="stat-value">${r.metrics.totalSpeaks}</div><div class="stat-label">Speaks</div></div>
        <div class="stat-card"><div class="stat-value">${r.metrics.ruleViolations}</div><div class="stat-label">Violations</div></div>
        <div class="stat-card"><div class="stat-value">${formatTokens(r.metrics.totalTokens, r.metrics.llmUsage)}</div><div class="stat-label">Tokens</div></div>
        <div class="stat-card"><div class="stat-value">${r.metrics.avgLatencyMs.toFixed(1)}ms</div><div class="stat-label">Avg Latency</div></div>
        <div class="stat-card"><div class="stat-value">${r.metrics.estimatedCost.incomplete ? "≥ " : ""}${r.metrics.estimatedCost.amount.toFixed(4)} ${esc(r.metrics.estimatedCost.currency)}</div><div class="stat-label">Estimated Cost</div></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Mood Heatmap</h2>
          <span class="badge">agents x ticks</span>
        </div>
        ${legend([
          ...MOOD_STEPS.map(({ color, name }) => [swatch(color), name]),
          ['<span class="swatch swatch-empty"></span>', "Other"],
        ], "How the report counts each mood. It does not know the other ones. An empty cell has no mood.")}
        <div class="chart-container" id="mood-heatmap" style="height:${Math.max(100, agents.length * 28 + 44)}px"></div>
        ${chartValues("mood", "Mood Heatmap", () => agentsByTick("mood", r, (a) => a.moodTrajectory.map((s) => [s.tick, s.mood])))}
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Energy Over Time</h2>
        </div>
        ${energyLegend(agents)}
        <div class="chart-container" id="energy-chart" style="height:280px"></div>
        ${chartValues("energy", "Energy Over Time", () => agentsByTick("energy", r, (a) => a.energyTrajectory.map((s) => [s.tick, s.energy])))}
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Action Distribution</h2>
        </div>
        ${legend(ACTIONS.map(({ color, name }) => [swatch(color), name]), "Actions in the whole run")}
        <div class="chart-container" id="action-bars" style="height:${Math.max(80, agents.length * 28 + 22)}px"></div>
        ${chartValues("actions", "Action Distribution", () => ({
          head: ["Agent", ...ACTIONS.map(({ name }) => name), "total"],
          rows: agents.map((a) => [a.name, ...ACTIONS.map(({ key }) => a.actions[key] || 0), a.totalActions]),
        }))}
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Top Tools</h2>
          <span class="badge">${topTools.length}</span>
        </div>
        <div class="event-list">
          ${topTools.map((t, i) => `
            <div class="event-row">
              <span class="event-tick">#${i + 1}</span>
              <span class="event-type">${esc(t.name)}</span>
              <span class="event-payload">${t.count} calls</span>
            </div>
          `).join("")}
          ${topTools.length === 0 ? '<div class="empty-state"><div class="empty-state-text">No tool calls recorded.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Topics</h2>
          <div style="display:flex;gap:6px">
            <button class="btn btn-sm" id="topics-refresh" aria-label="Refresh topics">Refresh</button>
          </div>
        </div>
        <div class="event-list">
          ${(state.topics || []).map((t) => `
            <div class="event-row">
              <span class="event-type">${esc(t.topic)}</span>
              <span class="event-agent">${esc(t.trend)}</span>
              <span class="event-payload">${esc(t.evidence)} (conf: ${Number(t.confidence || 0).toFixed(2)})</span>
            </div>
          `).join("")}
          ${!state.topics || state.topics.length === 0 ? '<div class="empty-state"><div class="empty-state-text">No topics yet. Select Refresh to look for them.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Timeline</h2>
          <div style="display:flex;gap:6px;align-items:center">
            <span class="badge">${r.timeline.length} events</span>
            ${exportButton("timeline", "timeline")}
          </div>
        </div>
        <div class="report-timeline" ${scrolls("Timeline")}>
          ${r.timeline.slice(0, 100).map((t) => `
            <div class="timeline-entry timeline-${esc(t.type)}">
              <span class="event-tick">${formatSimTime(t)}</span>
              <span class="timeline-desc">${esc(t.description)}</span>
            </div>
          `).join("")}
          ${r.timeline.length === 0 ? '<div class="empty-state"><div class="empty-state-text">No timeline events.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Per-Agent Summary</h2>
          ${exportButton("agents", "agents")}
        </div>
        <div class="agent-report-grid">
          ${pageOf("reportAgents", agents).map((a) => {
            const lastMood = a.moodTrajectory.length ? a.moodTrajectory[a.moodTrajectory.length - 1].mood : "?";
            const lastEnergy = a.energyTrajectory.length ? a.energyTrajectory[a.energyTrajectory.length - 1].energy : 0;
            return `
              <div class="agent-report-card">
                <h3 class="agent-name">${esc(a.name)}</h3>
                <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px">${a.personality.join(", ")}</div>
                <div class="agent-state">
                  <div class="agent-state-item"><span class="agent-state-label">Actions:</span> ${a.totalActions}</div>
                  <div class="agent-state-item"><span class="agent-state-label">Mood:</span> ${esc(lastMood)}</div>
                  <div class="agent-state-item"><span class="agent-state-label">Energy:</span> ${lastEnergy}</div>
                  <div class="agent-state-item"><span class="agent-state-label">Speaks:</span> ${a.actions.speak}</div>
                  <div class="agent-state-item"><span class="agent-state-label">Observes:</span> ${a.actions.observe}</div>
                  <div class="agent-state-item"><span class="agent-state-label">Tools:</span> ${a.actions.tool_call}</div>
                  <div class="agent-state-item"><span class="agent-state-label">Tokens:</span> ${formatTokens(a.observability?.tokenUsage?.lifetimeTokens, a.observability?.tokenUsage)}</div>
                  <div class="agent-state-item"><span class="agent-state-label">Latency:</span> ${Number(a.observability?.latency?.avgMs ?? 0).toFixed(1)}ms</div>
                  <div class="agent-state-item"><span class="agent-state-label">Cost:</span> ${a.observability?.cost?.incomplete ? "≥ " : ""}${Number(a.observability?.cost?.estimated ?? 0).toFixed(4)} ${esc(a.observability?.cost?.currency ?? "USD")}</div>
                </div>
              </div>
            `;
          }).join("")}
          ${renderPager("reportAgents", agents.length)}
        </div>
      </div>
    `;
  }

  function renderNetworkSubTab(r) {
    const net = r.network;
    if (!net) {
      return `<div class="empty-state" style="padding:48px"><div class="empty-state-text">No network analysis: this run has no relationships.</div></div>`;
    }
    const topCentrality = [...net.centrality].sort((a, b) => b.eigenvector - a.eigenvector).slice(0, 5);
    const densityLast = net.density.length ? net.density[net.density.length - 1].value : 0;
    const changes = net.relationshipChanges.slice(-20).reverse();
    return `
      <div class="stats-row">
        <div class="stat-card"><div class="stat-value">${(densityLast * 100).toFixed(1)}%</div><div class="stat-label">Final density</div></div>
        <div class="stat-card"><div class="stat-value">${(net.reciprocity * 100).toFixed(1)}%</div><div class="stat-label">Reciprocity</div></div>
        <div class="stat-card"><div class="stat-value">${net.communities.length}</div><div class="stat-label">Communities</div></div>
        <div class="stat-card"><div class="stat-value">${net.sociogramFinal.edges.length}</div><div class="stat-label">Edges</div></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Top agents by centrality (eigenvector)</h2>
          ${exportButton("centrality", "centrality")}
        </div>
        <div class="event-list">
          ${topCentrality.map((c, i) => `
            <div class="event-row">
              <span class="event-tick">#${i + 1}</span>
              <span class="event-type">${esc(c.agentId)}</span>
              <span class="event-payload">degree ${c.degree} &middot; between ${c.betweenness.toFixed(3)} &middot; eigen ${c.eigenvector.toFixed(3)}</span>
            </div>
          `).join("")}
          ${topCentrality.length === 0 ? '<div class="empty-state"><div class="empty-state-text">The graph is empty.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h2 class="card-title">Communities</h2></div>
        <div class="event-list">
          ${pageOf("communities", net.communities).map((c) => `
            <div class="event-row">
              <span class="event-type">${esc(c.id)}</span>
              <span class="event-agent">${c.members.length} members</span>
              <span class="event-payload">cohesion ${c.cohesion.toFixed(3)} &middot; ${c.members.map(esc).join(", ")}</span>
            </div>
          `).join("")}
          ${renderPager("communities", net.communities.length)}
          ${net.communities.length === 0 ? '<div class="empty-state"><div class="empty-state-text">No community above the threshold.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h2 class="card-title">Homophily</h2></div>
        <div class="event-list">
          ${net.homophily.map((h) => `
            <div class="event-row">
              <span class="event-type">${esc(h.attribute)}</span>
              <span class="event-payload">assortativity ${h.assortativity.toFixed(3)}</span>
            </div>
          `).join("")}
          ${net.homophily.length === 0 ? '<div class="empty-state"><div class="empty-state-text">Not enough attributes.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Relationship changes</h2>
          <span class="badge">${net.relationshipChanges.length}</span>
          ${exportButton("relationships", "relationships")}
        </div>
        <div class="event-list">
          ${changes.map((c) => `
            <div class="event-row">
              <span class="event-tick">T${c.tick}</span>
              <span class="event-type">${esc(c.type)}</span>
              <span class="event-payload">${esc(c.from)} → ${esc(c.to)} ${c.fromType ? `(${esc(c.fromType)})` : ""}${c.toType ? ` → ${esc(c.toType)}` : ""}${c.delta != null ? ` Δ ${c.delta.toFixed(2)}` : ""}</span>
            </div>
          `).join("")}
          ${changes.length === 0 ? '<div class="empty-state"><div class="empty-state-text">No changes recorded.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h2 class="card-title">${LINES.density.title}</h2></div>
        ${lineChart("density", r)}
      </div>
    `;
  }

  function renderDialogueSubTab(r) {
    const d = r.dialogue;
    if (!d) {
      return `<div class="empty-state" style="padding:48px"><div class="empty-state-text">No dialogue analysis: no one has spoken in this run.</div></div>`;
    }
    const topResponders = [...d.responseRate].sort((a, b) => b.rate - a.rate).slice(0, 8);
    return `
      <div class="stats-row">
        <div class="stat-card"><div class="stat-value">${d.conversationStats.total}</div><div class="stat-label">Conversations</div></div>
        <div class="stat-card"><div class="stat-value">${d.conversationStats.avgTurns.toFixed(1)}</div><div class="stat-label">Average turns</div></div>
        <div class="stat-card"><div class="stat-value">${d.voiceGini.toFixed(3)}</div><div class="stat-label">Voice Gini</div></div>
        <div class="stat-card"><div class="stat-value">${d.speakMatrix.reduce((s, e) => s + e.count, 0)}</div><div class="stat-label">Messages</div></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Messages by agent</h2>
          ${exportButton("voice", "voice")}
        </div>
        ${legend([[swatch(SERIES_COLOR), "Messages"]], "A message to several agents counts once")}
        <div class="chart-container" id="voice-chart" style="height:${Math.max(80, d.voiceByAgent.length * 24 + 22)}px"></div>
        ${chartValues("voice", "Messages by agent", () => ({ head: ["Agent", "Messages"], rows: d.voiceByAgent.map((v) => [v.agentId, v.speaks]) }))}
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Who speaks to whom</h2>
          ${exportButton("speakMatrix", "speakMatrix")}
        </div>
        ${matrixLegend(d.speakMatrix)}
        <div class="chart-container" id="speak-heatmap" style="height:${Math.max(220, (new Set(d.speakMatrix.map(e => e.from)).size + 1) * 26 + 80)}px"></div>
        ${chartValues("speakers", "Who speaks to whom", () => ({ head: ["From", "To", "Messages"], rows: d.speakMatrix.map((e) => [e.from, receiver(e.to), e.count]) }))}
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Response rate</h2>
          ${exportButton("responseRate", "responseRate")}
        </div>
        <div class="event-list">
          ${topResponders.map((rr) => `
            <div class="event-row">
              <span class="event-type">${esc(rr.agentId)}</span>
              <span class="event-agent">${rr.speaksOut} direct messages</span>
              <span class="event-payload">${rr.repliesReceived} replies &middot; ${(rr.rate * 100).toFixed(1)}%</span>
            </div>
          `).join("")}
          ${topResponders.length === 0 ? '<div class="empty-state"><div class="empty-state-text">No direct messages recorded.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h2 class="card-title">Average message length</h2></div>
        <div class="event-list">
          ${pageOf("messageChars", d.avgMessageChars).map((m) => `
            <div class="event-row">
              <span class="event-type">${esc(m.agentId)}</span>
              <span class="event-payload">avg ${m.avg.toFixed(1)} characters &middot; σ ${m.stddev.toFixed(1)}</span>
            </div>
          `).join("")}
          ${renderPager("messageChars", d.avgMessageChars.length)}
        </div>
      </div>
    `;
  }

  function renderShockSubTab(r) {
    const s = r.shock;
    if (!s) {
      return `<div class="empty-state" style="padding:48px"><div class="empty-state-text">No policy trigger recorded. Call recordPolicyTrigger(tick, description) to get this analysis.</div></div>`;
    }
    const rows = [
      { label: "Dominant mood", pre: (s.pre ? s.pre.avgMood : "—"), post: s.post.avgMood, delta: !s.deltas ? "—" : s.deltas.moodChanged ? "changed" : "unchanged" },
      { label: "Average energy", pre: s.pre ? s.pre.avgEnergy.toFixed(2) : "—", post: s.post.avgEnergy.toFixed(2), delta: s.deltas ? formatDelta(s.deltas.avgEnergy) : "—" },
      { label: "Speak rate (/tick/agent)", pre: s.pre ? s.pre.speakRate.toFixed(3) : "—", post: s.post.speakRate.toFixed(3), delta: s.deltas ? formatDelta(s.deltas.speakRate) : "—" },
      { label: "Violation rate (/tick)", pre: s.pre ? s.pre.violationRate.toFixed(3) : "—", post: s.post.violationRate.toFixed(3), delta: s.deltas ? formatDelta(s.deltas.violationRate) : "—" },
      { label: "Tool call rate (/tick/agent)", pre: s.pre ? s.pre.toolCallRate.toFixed(3) : "—", post: s.post.toolCallRate.toFixed(3), delta: s.deltas ? formatDelta(s.deltas.toolCallRate) : "—" },
    ];
    return `
      <div class="stats-row">
        <div class="stat-card"><div class="stat-value">T${s.triggerTick}</div><div class="stat-label">Trigger tick</div></div>
        <div class="stat-card"><div class="stat-value">${s.windowTicks}</div><div class="stat-label">Window (ticks)</div></div>
        <div class="stat-card"><div class="stat-value">${s.recoveryTicks == null ? "—" : s.recoveryTicks}</div><div class="stat-label">Recovery ticks</div></div>
      </div>
      ${s.description ? `<div class="section-subtitle">${esc(s.description)}</div>` : ""}
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Before and after the trigger</h2>
          ${exportButton("shock", "shock")}
        </div>
        <div class="event-list">
          ${rows.map((r) => `
            <div class="event-row">
              <span class="event-type">${esc(r.label)}</span>
              <span class="event-agent">pre ${esc(String(r.pre))}</span>
              <span class="event-payload">post ${esc(String(r.post))} &middot; Δ ${esc(String(r.delta))}</span>
            </div>
          `).join("")}
        </div>
      </div>
    `;
  }

  function renderArchetypesSubTab(r) {
    const arch = r.archetypes;
    if (!arch || arch.perAgent.length === 0) {
      return `<div class="empty-state" style="padding:48px"><div class="empty-state-text">No archetypes calculated.</div></div>`;
    }
    const grouped = new Map();
    for (const a of arch.perAgent) {
      if (!grouped.has(a.archetype)) grouped.set(a.archetype, []);
      grouped.get(a.archetype).push(a);
    }
    return `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Archetypes by agent</h2>
          ${exportButton("archetypes", "archetypes")}
        </div>
        <div class="agent-report-grid">
          ${pageOf("archetypes", arch.perAgent).map((a) => `
            <div class="agent-report-card">
              <h3 class="agent-name">${esc(a.agentId)}</h3>
              <div style="margin:6px 0 8px"><span class="badge">${esc(a.archetype)}</span> <span style="color:var(--text-muted)">score ${a.score.toFixed(2)}</span></div>
              <div style="font-size:12px;color:var(--text-muted);margin-bottom:6px">${esc(a.rationale)}</div>
              <div class="agent-state">
                <div class="agent-state-item"><span class="agent-state-label">compliant:</span> ${a.subScores.compliant.toFixed(2)}</div>
                <div class="agent-state-item"><span class="agent-state-label">skeptic:</span> ${a.subScores.skeptic.toFixed(2)}</div>
                <div class="agent-state-item"><span class="agent-state-label">resistant:</span> ${a.subScores.resistant.toFixed(2)}</div>
                <div class="agent-state-item"><span class="agent-state-label">apathetic:</span> ${a.subScores.apathetic.toFixed(2)}</div>
              </div>
            </div>
          `).join("")}
          ${renderPager("archetypes", arch.perAgent.length)}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">${LINES.moodVariance.title}</h2>
          ${exportButton("moodVariance", "moodVariance")}
        </div>
        ${lineChart("moodVariance", r)}
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">${LINES.contagion.title}</h2>
        </div>
        ${lineChart("contagion", r)}
      </div>
    `;
  }

  function renderNarrativeSubTab() {
    const n = state.narrative;
    const quotes = n?.quotes || (n ? [] : []);
    return `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">LLM narrative</h2>
          <div style="display:flex;gap:6px">
            <button class="btn btn-sm" id="narrative-generate" ${!state.reportRunId ? "disabled" : ""}>${state.narrativeLoading ? "Generating..." : (n ? "Generate again" : "Generate narrative")}</button>
          </div>
        </div>
        ${!state.reportRunId ? `<div class="empty-state"><div class="empty-state-text">Select a world to generate its narrative.</div></div>` : ""}
        ${n ? `
          <div class="event-list">
            ${n.arc.map((a) => `
              <div class="event-row">
                <span class="event-type">${esc(a.phase)}</span>
                <span class="event-payload">${esc(a.summary)}</span>
              </div>
            `).join("")}
          </div>
        ` : (state.reportRunId ? `<div class="empty-state"><div class="empty-state-text">No narrative yet. Select "Generate narrative".</div></div>` : "")}
      </div>

      ${n && n.perAgentArc?.length ? `
        <div class="card">
          <div class="card-header"><h2 class="card-title">Arcs by agent</h2></div>
          <div class="agent-report-grid">
            ${pageOf("agentArcs", n.perAgentArc).map((p) => `
              <div class="agent-report-card">
                <h3 class="agent-name">${esc(p.agentId)}</h3>
                <div style="font-size:13px;color:var(--text-muted)">${esc(p.arc)}</div>
              </div>
            `).join("")}
            ${renderPager("agentArcs", n.perAgentArc.length)}
          </div>
        </div>
      ` : ""}

      ${n && quotes.length ? `
        <div class="card">
          <div class="card-header"><h2 class="card-title">Emblematic quotes</h2></div>
          <div class="event-list">
            ${quotes.map((q) => `
              <div class="event-row">
                <span class="event-tick">T${q.tick}</span>
                <span class="event-type">${esc(q.agentId)} · ${esc(q.tag)}</span>
                <span class="event-payload">"${esc(q.content)}"</span>
              </div>
            `).join("")}
          </div>
        </div>
      ` : ""}
    `;
  }

  function formatDelta(v) {
    const sign = v > 0 ? "+" : v < 0 ? "" : "";
    return `${sign}${v.toFixed(3)}`;
  }

  // ── Chart drawing ───────────────────────────────────────────────────
  // The colours of a set can be told apart with every kind of colour blindness: tests/studio/contrast.test.ts
  // checks it. `ink` is for what is written on the colour.
  const INK = { muted: "#8b949e", text: "#e6edf3", dark: "#0d1117", light: "#ffffff" };
  /** From unpleasant to pleasant. */
  const MOOD_STEPS = [
    { name: "Very unpleasant", color: "#ffb77c", ink: INK.dark },
    { name: "Unpleasant", color: "#c4620e", ink: INK.dark },
    { name: "Neutral", color: "#7d8590", ink: INK.dark },
    { name: "Pleasant", color: "#1f6feb", ink: INK.light },
    { name: "Very pleasant", color: "#a5d6ff", ink: INK.dark },
  ];
  const ACTIONS = [
    { key: "speak", name: "speak", color: "#388bfd" },
    { key: "observe", name: "observe", color: "#a5d6ff" },
    { key: "interact", name: "interact", color: "#f2cc60" },
    { key: "tool_call", name: "tool call", color: "#d28e05" },
    { key: "finish", name: "finish", color: "#a04a00" },
  ];
  /** From few to many. */
  const COUNT_STEPS = [
    { color: "#1b3a63", ink: INK.light },
    { color: "#2163b5", ink: INK.light },
    { color: "#388bfd", ink: INK.dark },
    { color: "#79c0ff", ink: INK.dark },
    { color: "#cae8ff", ink: INK.dark },
  ];
  /** One for each agent that is followed. More could not all be told apart. */
  const FOLLOW_COLORS = ["#58a6ff", "#f0883e", "#e6edf3"];
  /** Everyone else in the energy chart, once someone is followed. */
  const BEHIND_COLOR = "#484f58";
  const SERIES_COLOR = "#58a6ff";

  // As in src/analysis/moodValence.ts, which gives the numbers of the report.
  const MOOD_VALENCE = {
    neutral: 0, neutro: 0, neutra: 0, thoughtful: 0.1, riflessivo: 0.1, riflessiva: 0.1, curious: 0.2, curioso: 0.2, curiosa: 0.2,
    happy: 0.8, felice: 0.8, contento: 0.7, contenta: 0.7, excited: 0.9, eccitato: 0.9, eccitata: 0.9, entusiasta: 0.9,
    calm: 0.5, calmo: 0.5, calma: 0.5, sereno: 0.6, serena: 0.6, hopeful: 0.6, speranzoso: 0.6, speranzosa: 0.6,
    optimistic: 0.7, ottimista: 0.7, determined: 0.5, determinato: 0.5, determinata: 0.5,
    sad: -0.6, triste: -0.6, angry: -0.9, arrabbiato: -0.9, arrabbiata: -0.9, furioso: -1, furiosa: -1,
    anxious: -0.5, ansioso: -0.5, ansiosa: -0.5, preoccupato: -0.4, preoccupata: -0.4, worried: -0.4,
    frustrated: -0.6, frustrato: -0.6, frustrata: -0.6, irritated: -0.4, irritato: -0.4, irritata: -0.4,
    pessimistic: -0.5, pessimista: -0.5, resigned: -0.3, rassegnato: -0.3, rassegnata: -0.3,
  };
  function moodStep(mood) {
    const valence = MOOD_VALENCE[mood.toLowerCase()];
    if (valence === undefined) return null;
    return MOOD_STEPS[valence < -0.7 ? 0 : valence < -0.2 ? 1 : valence <= 0.2 ? 2 : valence <= 0.7 ? 3 : 4];
  }

  const reportAgents = (r) => r.agents.filter((a) => a.role !== "control");
  const short = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);
  const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;
  /** A message without a receiver of its own is for everyone. */
  const receiver = (id) => (id === "*" ? "everyone" : id);

  // ── What goes with a chart: a legend and its values ─────────────────
  const swatch = (color) => `<span class="swatch" style="background:${color}"></span>`;
  /** `items` are pairs of a mark and what it means. `note` says what the chart measures. */
  function legend(items, note = "") {
    return `
      <div class="legend">
        ${items.map(([mark, name]) => `<span class="legend-item">${mark}${esc(name)}</span>`).join("")}
        ${note ? `<span class="legend-note">${esc(note)}</span>` : ""}
      </div>
    `;
  }

  /** A button, and once it is pressed the numbers behind a chart. `table` is asked for them only then. */
  function chartValues(id, name, table) {
    const open = state.openValues.includes(id);
    const what = open ? "Hide values" : "Show values";
    const button = `<button class="btn btn-sm btn-quiet chart-values" data-values="${id}" aria-expanded="${open}" aria-label="${what}: ${esc(name)}">${what}</button>`;
    if (!open) return button;
    const { head, rows, pager = "" } = table();
    return `
      ${button}
      <div class="values-table" ${scrolls(`Values: ${name}`)}>
        <table class="data-table">
          <thead><tr>${head.map((cell) => `<th scope="col">${esc(cell)}</th>`).join("")}</tr></thead>
          <tbody>
            ${pageOf(`${id}Values`, rows).map(([first, ...cells]) => `
              <tr><th scope="row">${esc(first)}</th>${cells.map((cell) => `<td>${esc(cell)}</td>`).join("")}</tr>
            `).join("")}
          </tbody>
        </table>
      </div>
      ${pager}
      ${renderPager(`${id}Values`, rows.length)}
    `;
  }

  const TABLE_AGENTS = 10;
  /** A row for each tick and a column for each agent. `read` gives what an agent had at each tick. */
  function agentsByTick(id, r, read) {
    const agents = reportAgents(r);
    const shown = pageOf(`${id}Agents`, agents, TABLE_AGENTS);
    const values = shown.map((a) => new Map(read(a)));
    return {
      head: ["Tick", ...shown.map((a) => a.name)],
      rows: Array.from({ length: r.summary.totalTicks + 1 }, (_, tick) => [`T${tick}`, ...values.map((of) => of.get(tick) ?? "–")]),
      pager: renderPager(`${id}Agents`, agents.length, false, { size: TABLE_AGENTS, unit: "Agents " }),
    };
  }

  /** The agents with a colour of their own in the energy chart. A few all have one, among many they are chosen. */
  function followedAmong(agents) {
    if (agents.length <= FOLLOW_COLORS.length) return new Map(agents.map((a, i) => [a.agentId, FOLLOW_COLORS[i]]));
    return new Map(state.followed.map(({ agentId, color }) => [agentId, color]));
  }

  function follow(agentId) {
    const others = state.followed.filter((followed) => followed.agentId !== agentId);
    if (others.length < state.followed.length) {
      state.followed = others;
      return;
    }
    // Who is still followed keeps the same colour.
    const kept = others.slice(1 - FOLLOW_COLORS.length);
    const color = FOLLOW_COLORS.find((free) => kept.every((followed) => followed.color !== free));
    state.followed = [...kept, { agentId, color }];
  }

  function energyLegend(agents) {
    const followed = followedAmong(agents);
    if (agents.length <= FOLLOW_COLORS.length) return legend(agents.map((a) => [swatch(followed.get(a.agentId)), a.name]), "Energy from 0 to 100");
    return `
      ${legend([[swatch(followed.size ? BEHIND_COLOR : INK.muted), followed.size ? "everyone else" : "everyone"]], `Energy from 0 to 100. Choose up to ${FOLLOW_COLORS.length} agents to follow.`)}
      <div class="legend" role="group" aria-label="Agents to follow">
        ${pageOf("energyLegend", agents).map((a) => `
          <button class="btn btn-sm btn-quiet follow" data-follow="${esc(a.agentId)}" aria-pressed="${followed.has(a.agentId)}">${swatch(followed.get(a.agentId) ?? "transparent")}${esc(a.name)}</button>
        `).join("")}
      </div>
      ${renderPager("energyLegend", agents.length)}
    `;
  }

  // ── What is under the pointer ───────────────────────────────────────
  function hideTip() {
    document.getElementById("tip")?.remove();
    document.querySelector(".chart-mark")?.remove();
  }

  /**
   * Says what is under the pointer. `find` takes a place on the canvas and gives the lines to show, the first one as
   * a title, and the box to mark.
   */
  function explain({ canvas, container }, find) {
    const show = (event) => {
      const { left, top } = canvas.getBoundingClientRect();
      const found = find(event.clientX - left, event.clientY - top);
      hideTip();
      if (!found) return;
      if (found.box) {
        const mark = document.createElement("div");
        mark.className = "chart-mark";
        const [x, y, width, height] = found.box;
        Object.assign(mark.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` });
        container.append(mark);
      }
      const tip = document.createElement("div");
      tip.id = "tip";
      // The table is for those who do not use a pointer.
      tip.setAttribute("aria-hidden", "true");
      tip.append(...found.lines.map((line) => {
        const row = document.createElement("div");
        row.textContent = line;
        return row;
      }));
      document.body.append(tip);
      // On the other side of the pointer where the window ends.
      const place = (at, size, room) => Math.max(4, at + 14 + size > room ? at - 14 - size : at + 14);
      tip.style.left = `${place(event.clientX, tip.offsetWidth, innerWidth)}px`;
      tip.style.top = `${place(event.clientY, tip.offsetHeight, innerHeight)}px`;
    };
    canvas.addEventListener("pointermove", show);
    canvas.addEventListener("pointerdown", show);
    canvas.addEventListener("pointerleave", (event) => {
      // A finger that is lifted leaves too, before anything could be read.
      if (event.pointerType !== "touch") hideTip();
    });
  }
  addEventListener("scroll", hideTip, true);
  addEventListener("keydown", (event) => {
    if (event.key === "Escape") hideTip();
  });
  addEventListener("pointerdown", (event) => {
    if (event.target.tagName !== "CANVAS") hideTip();
  });

  const FONT = "11px -apple-system, BlinkMacSystemFont, sans-serif";
  function write(ctx, text, x, y, { color = INK.muted, align = "left" } = {}) {
    ctx.font = FONT;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
  }
  /** As much of a word as there is room for, or nothing when it would say too little. */
  function fitting(ctx, text, room) {
    ctx.font = FONT;
    for (let max = text.length; max >= Math.min(5, text.length); max--) {
      if (ctx.measureText(short(text, max)).width <= room) return short(text, max);
    }
    return "";
  }
  function line(ctx, points, { color = "#30363d", width = 1 } = {}) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.stroke();
  }

  /** The container of a chart, or nothing when there is nothing to draw. It says so in place of the chart. */
  function chartRoom(id, items, nothing = "No data.") {
    const container = document.getElementById(id);
    if (!container) return null;
    if (items?.length) return container;
    container.innerHTML = `<div class="empty-state"><div class="empty-state-text">${nothing}</div></div>`;
    return null;
  }

  function drawMoodHeatmap() {
    const agents = reportAgents(state.report);
    const container = chartRoom("mood-heatmap", agents);
    if (!container) return;

    const maxTick = state.report.summary.totalTicks;
    const chart = addCanvas(container, `Mood of ${plural(agents.length, "agent")} from tick 0 to tick ${maxTick}. Show values has them as a table.`);
    const { ctx, width, height } = chart;
    const left = 120;
    const top = 30;
    const cellH = Math.min(28, (height - top - 10) / agents.length);
    // A run is measured before its first tick, as tick 0, and at the end of each one.
    const cellW = (width - left - 20) / (maxTick + 1);
    const gap = cellW > 4 ? 1 : 0;

    const tickStep = Math.max(1, Math.floor(maxTick / 15));
    for (let t = 0; t <= maxTick; t += tickStep) write(ctx, `T${t}`, left + t * cellW + cellW / 2, top - 8, { align: "center" });

    const moods = agents.map((a) => new Map(a.moodTrajectory.map((s) => [s.tick, s.mood])));
    agents.forEach((a, i) => {
      const y = top + i * cellH;
      write(ctx, short(a.name, 16), left - 8, y + cellH / 2 + 4, { color: INK.text, align: "right" });
      for (const [t, mood] of moods[i]) {
        if (!mood || t > maxTick) continue;
        const x = left + t * cellW + gap;
        const step = moodStep(mood);
        if (step) {
          ctx.fillStyle = step.color;
          ctx.fillRect(x, y + 1, cellW - 2 * gap, cellH - 2);
        } else {
          // A mood that is not in the list is only outlined.
          ctx.strokeStyle = INK.muted;
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 0.5, y + 1.5, cellW - 2 * gap - 1, cellH - 3);
        }
        const word = cellH >= 16 ? fitting(ctx, mood, cellW - 8) : "";
        if (word) {
          write(ctx, word, x + cellW / 2 - gap, y + cellH / 2 + 4, { color: step ? step.ink : INK.text, align: "center" });
        }
      }
    });

    explain(chart, (x, y) => {
      const i = Math.floor((y - top) / cellH);
      const t = Math.floor((x - left) / cellW);
      if (!agents[i] || t < 0 || t > maxTick) return null;
      return { lines: [`${agents[i].name}, tick ${t}`, moods[i].get(t) || "No mood recorded"], box: [left + t * cellW, top + i * cellH, cellW, cellH] };
    });
  }

  function drawEnergyChart() {
    const agents = reportAgents(state.report);
    const container = chartRoom("energy-chart", agents);
    if (!container) return;

    const maxTick = Math.max(1, state.report.summary.totalTicks);
    const followed = followedAmong(agents);
    const chart = addCanvas(container, `Energy of ${plural(agents.length, "agent")} from tick 0 to tick ${state.report.summary.totalTicks}. Show values has them as a table.`);
    const { ctx, width, height } = chart;
    const left = 50;
    const top = 20;
    const chartW = width - left - (followed.size ? 120 : 20);
    const chartH = height - top - 30;
    const xOf = (tick) => left + (tick / maxTick) * chartW;
    const yOf = (energy) => top + chartH - (energy / 100) * chartH;

    for (let v = 0; v <= 100; v += 25) {
      write(ctx, String(v), left - 6, yOf(v) + 3, { align: "right" });
      line(ctx, [[left, yOf(v)], [left + chartW, yOf(v)]], { color: v ? "#21262d" : "#30363d" });
    }
    const tickStep = Math.max(1, Math.floor(maxTick / 10));
    for (let t = 0; t <= maxTick; t += tickStep) write(ctx, `T${t}`, xOf(t), top + chartH + 16, { align: "center" });

    const pathOf = (a) => a.energyTrajectory.map((s) => [xOf(s.tick), yOf(s.energy)]);
    for (const a of agents) {
      if (!followed.has(a.agentId)) line(ctx, pathOf(a), followed.size ? { color: BEHIND_COLOR, width: 1 } : { color: INK.muted, width: 1.5 });
    }
    // On top of the others, with their names where they end.
    const ends = [];
    for (const a of agents) {
      const path = pathOf(a);
      if (!followed.has(a.agentId) || !path.length) continue;
      line(ctx, path, { color: followed.get(a.agentId), width: 2.5 });
      ends.push({ name: a.name, x: path.at(-1)[0], y: path.at(-1)[1] });
    }
    let free = 0;
    for (const { name, x, y } of ends.sort((a, b) => a.y - b.y)) {
      const at = Math.max(y + 4, free);
      write(ctx, short(name, 16), x + 8, at, { color: INK.text });
      free = at + 14;
    }

    const energies = agents.map((a) => new Map(a.energyTrajectory.map((s) => [s.tick, s.energy])));
    explain(chart, (x, y) => {
      const t = Math.round(((x - left) / chartW) * maxTick);
      if (t < 0 || t > maxTick) return null;
      const there = agents.map((a, i) => ({ a, energy: energies[i].get(t) })).filter(({ energy }) => energy !== undefined);
      if (!there.length) return null;
      const away = ({ energy }) => Math.abs(yOf(energy) - y);
      const nearest = Math.min(...there.map(away));
      const shown = there.filter((one) => followed.has(one.a.agentId) || away(one) === nearest).sort((a, b) => b.energy - a.energy);
      const more = shown.length > 8 ? [`and ${shown.length - 8} more`] : [];
      return { lines: [`Tick ${t}`, ...shown.slice(0, 8).map(({ a, energy }) => `${a.name}: ${energy}`), ...more], box: [xOf(t), top, 0, chartH] };
    });
  }

  function drawActionBars() {
    const agents = reportAgents(state.report);
    const container = chartRoom("action-bars", agents);
    if (!container) return;

    const chart = addCanvas(container, `Actions of each agent: ${listed(agents.map((a) => `${a.name} ${a.totalActions}`))}`);
    const { ctx, width, height } = chart;
    const left = 120;
    const top = 10;
    const barH = Math.min(28, (height - 2 * top) / agents.length);
    const chartW = width - left - 50;
    const most = Math.max(1, ...agents.map((a) => a.totalActions));

    agents.forEach((a, i) => {
      const y = top + i * barH;
      write(ctx, short(a.name, 16), left - 8, y + barH / 2 + 4, { color: INK.text, align: "right" });
      let x = left;
      for (const { key, color } of ACTIONS) {
        const w = ((a.actions[key] || 0) / most) * chartW;
        ctx.fillStyle = color;
        // A line of background between a part and the next one.
        ctx.fillRect(x, y + 3, w > 4 ? w - 2 : w, barH - 6);
        x += w;
      }
      write(ctx, String(a.totalActions), x + 6, y + barH / 2 + 4);
    });

    explain(chart, (x, y) => {
      const i = Math.floor((y - top) / barH);
      const a = agents[i];
      if (!a) return null;
      return {
        lines: [`${a.name}: ${plural(a.totalActions, "action")}`, ...ACTIONS.map(({ key, name }) => `${name}: ${a.actions[key] || 0}`)],
        box: [left, top + i * barH, chartW, barH],
      };
    });
  }

  function renderStoreRequired(storeName, feature) {
    return `
      <h1 class="section-title" id="page-title">${feature}</h1>
      <div class="empty-state" style="padding:60px">
        <div class="empty-state-icon" aria-hidden="true">&#x1F50C;</div>
        <div class="empty-state-text">This feature requires a ${storeName} store.</div>
        <div style="margin-top:16px">
          <button class="btn" data-nav="setup">View Setup Guide</button>
        </div>
      </div>
    `;
  }

  function renderSetup() {
    if (!state.capabilities) return '<h1 class="section-title" id="page-title">Store Setup</h1><div>Loading...</div>';
    const stores = state.capabilities.stores;

    return `
      <h1 class="section-title" id="page-title">Store Setup</h1>
      <div class="section-subtitle">Connect external stores to unlock additional Studio features</div>
      ${Object.entries(stores).map(([name, info]) => `
        <div class="store-guide">
          <div class="store-guide-header">
            <h2 class="store-guide-title" style="text-transform:capitalize">${name} Store</h2>
            <span class="store-guide-status ${info.connected ? "connected" : "disconnected"}">
              ${info.connected ? "Connected" : "Not Connected"}
            </span>
          </div>
          <div style="font-size:13px;color:var(--text-muted);margin-bottom:8px">${esc(info.description)}</div>
          <div class="store-guide-enables">
            <div style="font-size:12px;font-weight:600;margin-bottom:4px">Enables:</div>
            <ul>${info.enables.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>
          </div>
          ${!info.connected ? `<div class="code-block" ${scrolls(`Code for the ${name} store`)}>${esc(info.guide)}</div>` : ""}
        </div>
      `).join("")}
    `;
  }

  // ── Event handlers ─────────────────────────────────────────────────
  function attachNav(root) {
    root.querySelectorAll("[data-nav]").forEach((el) => {
      el.addEventListener("click", () => {
        navigate(el.getAttribute("data-nav"));
      });
    });
  }

  /** What the page and the panel have in common. */
  function attachLinks(root) {
    attachNav(root);
    root.querySelectorAll("[data-list]").forEach((el) => {
      el.addEventListener("click", () => turnPage(el.getAttribute("data-list"), Number(el.getAttribute("data-first"))));
    });
    root.querySelectorAll("[data-agent]").forEach((el) => {
      el.addEventListener("click", () => openPanel("agent", el.getAttribute("data-agent"), el));
    });
    root.querySelectorAll("[data-why]").forEach((el) => {
      el.addEventListener("click", () => openPanel("why", el.getAttribute("data-why"), el));
    });
  }

  function attachHandlers() {
    attachLinks(document.getElementById("page"));

    document.getElementById("changes-since")?.addEventListener("change", (event) => {
      // The latest intervention stays the latest: it is not a choice of this one.
      const latest = state.changes.moments.at(-1).id;
      state.changesSince = event.target.value === latest ? "" : event.target.value;
      state.firstRow.changes = 0;
      loadChanges();
    });

    document.querySelectorAll("[data-values]").forEach((el) => {
      el.addEventListener("click", () => {
        const id = el.getAttribute("data-values");
        state.openValues = state.openValues.includes(id) ? state.openValues.filter((open) => open !== id) : [...state.openValues, id];
        render();
      });
    });
    document.querySelectorAll("[data-follow]").forEach((el) => {
      el.addEventListener("click", () => {
        follow(el.getAttribute("data-follow"));
        render();
      });
    });

    // Perception page handlers
    const perceptionAgent = document.getElementById("perception-agent");
    if (perceptionAgent) {
      perceptionAgent.addEventListener("change", () => {
        state.perception.agentId = perceptionAgent.value.trim();
        state.firstRow.percepts = 0;
        writeAddress({ step: true });
        loadPerception();
      });
    }
    const perceptionRefresh = document.getElementById("perception-refresh");
    if (perceptionRefresh) {
      perceptionRefresh.addEventListener("click", loadPerception);
    }

    // Event filters
    const filterApply = document.getElementById("filter-apply");
    if (filterApply) {
      filterApply.addEventListener("click", () => {
        state.eventTypeFilter = document.getElementById("filter-type")?.value || "";
        state.eventAgentFilter = document.getElementById("filter-agent")?.value || "";
        loadEvents();
      });
    }
    const filterClear = document.getElementById("filter-clear");
    if (filterClear) {
      filterClear.addEventListener("click", () => {
        state.eventTypeFilter = "";
        state.eventAgentFilter = "";
        loadEvents();
      });
    }

    // Scenario start buttons
    document.querySelectorAll("[data-start-scenario]").forEach((el) => {
      el.addEventListener("click", (e) => {
        e.stopPropagation();
        const id = el.getAttribute("data-start-scenario");
        if (id) startScenario(id);
      });
    });

    // Scenario file upload
    const dropzone = document.getElementById("scenario-dropzone");
    const fileInput = document.getElementById("scenario-file");
    if (dropzone && fileInput) {
      dropzone.addEventListener("dragover", (e) => { e.preventDefault(); dropzone.style.borderColor = "var(--accent)"; });
      dropzone.addEventListener("dragleave", () => { dropzone.style.borderColor = ""; });
      dropzone.addEventListener("drop", (e) => {
        e.preventDefault();
        dropzone.style.borderColor = "";
        const file = e.dataTransfer?.files?.[0];
        if (file) handleScenarioFile(file);
      });
      fileInput.addEventListener("change", () => {
        const file = fileInput.files?.[0];
        if (file) handleScenarioFile(file);
      });
    }

    // Report refresh & download
    const reportRefresh = document.getElementById("report-refresh");
    if (reportRefresh) {
      reportRefresh.addEventListener("click", loadReport);
    }
    const reportDownload = document.getElementById("report-download");
    if (reportDownload) {
      reportDownload.addEventListener("click", () => {
        if (!state.report) return;
        const blob = new Blob([JSON.stringify(state.report, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `worldsim-report-${Date.now()}.json`;
        a.click();
        URL.revokeObjectURL(url);
      });
    }

    document.querySelectorAll("[data-export]").forEach((el) => {
      el.addEventListener("click", () => downloadCsv(el.getAttribute("data-export")));
    });

    const topicsRefresh = document.getElementById("topics-refresh");
    if (topicsRefresh && state.selectedWorldId) {
      topicsRefresh.addEventListener("click", async () => {
        const live = await liveReport();
        if (!live?.runId) return;
        await authFetch(`/api/reports/${encodeURIComponent(live.runId)}/topics`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ forceRefresh: true }),
        });
        await loadReport();
      });
    }

    document.querySelectorAll("[data-report-subtab]").forEach((el) => {
      el.addEventListener("click", () => {
        const id = el.getAttribute("data-report-subtab");
        if (!id || state.reportSubTab === id) return;
        state.reportSubTab = id;
        state.firstRow = {};
        writeAddress({ step: true });
        render();
      });
    });

    const narrativeGen = document.getElementById("narrative-generate");
    if (narrativeGen && state.reportRunId) {
      narrativeGen.addEventListener("click", async () => {
        state.narrativeLoading = true;
        render();
        try {
          const res = await authFetch(`/api/reports/${encodeURIComponent(state.reportRunId)}/narrative`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ forceRefresh: !!state.narrative }),
          });
          const data = await res.json();
          state.narrative = data?.narrative || null;
        } catch {
          state.narrative = null;
        } finally {
          state.narrativeLoading = false;
          render();
        }
      });
    }

    const worldsRefresh = document.getElementById("worlds-refresh");
    if (worldsRefresh) {
      worldsRefresh.addEventListener("click", loadWorlds);
    }
    const on = (id, type, handler) => document.getElementById(id)?.addEventListener(type, handler);
    on("compare-clear", "click", () => {
      state.selectedCompareRuns = [];
      state.compare = null;
      state.compareError = null;
      render();
    });
    on("compare-start", "click", loadComparison);
    on("compare-export", "click", () => download(`/api/compare/export?${compareQuery()}`, "worldsim-comparison.json"));
    on("compare-metric", "change", (event) => {
      state.compareMetric = event.target.value;
      render();
    });
    document.querySelectorAll("[data-open-run]").forEach((el) => {
      el.addEventListener("click", () => {
        navigate("dashboard", { worldId: el.getAttribute("data-world"), runId: el.getAttribute("data-open-run") });
      });
    });
    document.querySelectorAll("[data-compare-run]").forEach((el) => {
      el.addEventListener("click", () => {
        const runId = el.getAttribute("data-compare-run");
        const { selectedCompareRuns: selected } = state;
        state.selectedCompareRuns = selected.includes(runId) ? selected.filter((id) => id !== runId) : [...selected, runId];
        state.compare = null;
        state.compareError = null;
        render();
      });
    });
    document.querySelectorAll("[data-branch-run]").forEach((el) => {
      el.addEventListener("click", () => {
        state.branch = { runId: el.getAttribute("data-branch-run"), change: "publicEvent", error: null, starting: false };
        render();
      });
    });
    on("branch-change", "change", (event) => {
      state.branch.change = event.target.value;
      render();
    });
    on("branch-start", "click", startBranch);
    on("branch-cancel", "click", () => {
      state.branch = null;
      render();
    });

    // Search
    const searchBtn = document.getElementById("search-btn");
    if (searchBtn) {
      searchBtn.addEventListener("click", doSearch);
    }

    // Load conversations if on that page
    if (state.page === "conversations") loadConversations();
  }

  async function doSearch() {
    const query = document.getElementById("search-query")?.value;
    const agentId = document.getElementById("search-agent")?.value;
    const container = document.getElementById("search-results");
    if (!query || !container) return;

    container.innerHTML = "<div>Searching...</div>";
    try {
      const data = await authFetch("/api/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query, agentId: agentId || undefined, worldId: state.selectedWorldId || undefined, runId: state.selectedRunId || undefined, topK: 20 }),
      }).then((r) => r.json());

      if (data.error) {
        container.innerHTML = `<div class="card">${esc(data.error)}</div>`;
        return;
      }

      container.innerHTML = (data.results || []).map((r) => `
        <div class="memory-item" style="border-color:var(--accent)">
          <div class="memory-meta">Agent: ${esc(r.agentId)} &middot; Score: ${r.score.toFixed(3)}</div>
          <div class="memory-content">${esc(r.content)}</div>
        </div>
      `).join("") || '<div class="empty-state"><div class="empty-state-text">No results found.</div></div>';
    } catch (err) {
      container.innerHTML = `<div class="card">Search failed: ${esc(err.message)}</div>`;
    }
  }

  async function loadConversations() {
    const container = document.getElementById("conversations-container");
    if (!container) return;

    try {
      const data = await askRun("/conversations?limit=100");
      const convs = data.conversations || [];

      if (convs.length === 0) {
        container.innerHTML = '<div class="empty-state"><div class="empty-state-text">No conversations recorded.</div></div>';
        return;
      }

      container.innerHTML = convs.map((c) => `
        <div class="conversation-item from-left">
          <div class="conversation-meta">${esc(c.fromAgentId)} &rarr; ${esc(c.toAgentId || "broadcast")} &middot; Tick ${c.tick}</div>
          <div>${esc(c.content)}</div>
        </div>
      `).join("");
    } catch (err) {
      container.innerHTML = `<div class="card">Failed to load: ${esc(err.message)}</div>`;
    }
  }

  function handleScenarioFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const scenario = JSON.parse(reader.result);
        const preview = document.getElementById("scenario-preview");
        if (preview) {
          preview.innerHTML = `
            <div style="margin-top:12px;padding:12px;background:var(--bg);border-radius:var(--radius);border:1px solid var(--border)">
              <h3 style="margin-bottom:8px">${esc(scenario.name || "Custom Scenario")}</h3>
              <div style="font-size:13px;color:var(--text-muted);margin-bottom:8px">${esc(scenario.description || "")}</div>
              <div style="font-size:12px;color:var(--text-muted)">
                Agents: ${scenario.agents?.length ?? 0} &middot; Ticks: ${scenario.maxTicks ?? "?"}
              </div>
              <button class="btn" style="margin-top:12px" id="start-custom-scenario">Start Simulation</button>
            </div>
          `;
          document.getElementById("start-custom-scenario")?.addEventListener("click", () => {
            startCustomScenario(scenario);
          });
        }
      } catch {
        alert("Invalid JSON file.");
      }
    };
    reader.readAsText(file);
  }

  // ── Sociological analysis rendering ────────────────────────────────
  const percent = (v) => `${(v * 100).toFixed(1)}%`;
  /** The charts with one line: where they are, what they are called, what they measure and their points. */
  const LINES = {
    density: {
      title: "Density over time", name: "Density", format: percent,
      note: "Relationships out of all those that there could be, one for each direction",
      points: (r) => r.network.density.map((p) => ({ x: p.tick, y: p.value })),
    },
    moodVariance: {
      title: "Mood variance over time", name: "Variance", format: (v) => v.toFixed(2),
      note: "0 when all moods are equally pleasant, 1 when half are at each end",
      points: (r) => r.archetypes.moodVarianceByTick.map((p) => ({ x: p.tick, y: p.variance })),
    },
    contagion: {
      title: "Emotional contagion (correlation with neighbours)", name: "Correlation r", format: (v) => v.toFixed(2), range: [-1, 1],
      note: "Between the mood of the neighbours and how the mood of an agent changes in the next tick: above 0 it moves towards theirs, below 0 away, near 0 there is no link",
      points: (r) => r.archetypes.emotionalContagion.map((p) => ({ x: p.tick, y: p.correlationNeighbors })),
    },
  };

  /** The body of the card of a chart with one line. */
  function lineChart(id, r) {
    const { title, name, note, format, points } = LINES[id];
    return `
      ${legend([[swatch(SERIES_COLOR), name]], note)}
      <div class="chart-container" id="${id}-chart" style="height:240px"></div>
      ${chartValues(id, title, () => ({ head: ["Tick", name], rows: points(r).map(({ x, y }) => [`T${x}`, format(y)]) }))}
    `;
  }

  function drawLine(id) {
    const { name, format, range, points: read } = LINES[id];
    const points = read(state.report);
    const container = chartRoom(`${id}-chart`, points);
    if (!container) return;
    const [first, last] = [points[0], points.at(-1)];
    const chart = addCanvas(container, `${name} by tick: ${format(first.y)} at tick ${first.x}, ${format(last.y)} at tick ${last.x}. Show values has them all as a table.`);
    const { ctx, width, height } = chart;
    const left = 52;
    const top = 20;
    const chartW = width - left - 24;
    const chartH = height - top - 28;
    const ys = points.map((p) => p.y);
    const [yMin, yMax] = range || [Math.min(0, ...ys), Math.max(0.0001, ...ys)];
    const xOf = (x) => left + (last.x === first.x ? 0 : ((x - first.x) / (last.x - first.x)) * chartW);
    const yOf = (y) => top + chartH - ((y - yMin) / (yMax - yMin || 1)) * chartH;

    for (const y of [yMin, (yMin + yMax) / 2, yMax]) {
      write(ctx, format(y), left - 6, yOf(y) + 3, { align: "right" });
      line(ctx, [[left, yOf(y)], [left + chartW, yOf(y)]], { color: y === yMin ? "#30363d" : "#21262d" });
    }
    const tickStep = Math.max(1, Math.floor((last.x - first.x) / 10));
    for (let x = first.x; x <= last.x; x += tickStep) write(ctx, `T${x}`, xOf(x), height - 8, { align: "center" });

    line(ctx, points.map((p) => [xOf(p.x), yOf(p.y)]), { color: SERIES_COLOR, width: 2 });
    // One tick alone has no line.
    ctx.beginPath();
    ctx.arc(xOf(last.x), yOf(last.y), 3, 0, Math.PI * 2);
    ctx.fillStyle = SERIES_COLOR;
    ctx.fill();

    explain(chart, (x) => {
      const near = points.reduce((best, p) => (Math.abs(xOf(p.x) - x) < Math.abs(xOf(best.x) - x) ? p : best));
      return { lines: [`Tick ${near.x}`, `${name}: ${format(near.y)}`], box: [xOf(near.x), top, 0, chartH] };
    });
  }

  function drawVoiceBars() {
    const agents = state.report.dialogue.voiceByAgent;
    const container = chartRoom("voice-chart", agents);
    if (!container) return;
    const chart = addCanvas(container, `Messages of each agent: ${listed(agents.map((v) => `${v.agentId} ${v.speaks}`))}`);
    const { ctx, width, height } = chart;
    const left = 140;
    const top = 10;
    const rowH = Math.min(24, (height - 2 * top) / agents.length);
    const chartW = width - left - 50;
    const most = Math.max(1, ...agents.map((v) => v.speaks));
    agents.forEach((v, i) => {
      const y = top + i * rowH;
      const w = (v.speaks / most) * chartW;
      write(ctx, short(v.agentId, 20), left - 8, y + rowH / 2 + 4, { color: INK.text, align: "right" });
      ctx.fillStyle = SERIES_COLOR;
      ctx.fillRect(left, y + 2, w, rowH - 4);
      write(ctx, String(v.speaks), left + w + 6, y + rowH / 2 + 4);
    });
    explain(chart, (x, y) => {
      const i = Math.floor((y - top) / rowH);
      return agents[i] ? { lines: [agents[i].agentId, plural(agents[i].speaks, "message")], box: [left, top + i * rowH, chartW, rowH] } : null;
    });
  }

  /** The steps in use for counts up to `most`, each with the highest count that it stands for. */
  function countSteps(most) {
    const steps = Math.min(most, COUNT_STEPS.length);
    return Array.from({ length: steps }, (_, i) => ({
      ...COUNT_STEPS[steps === 1 ? 2 : Math.round((i * (COUNT_STEPS.length - 1)) / (steps - 1))],
      upTo: Math.round(((i + 1) * most) / steps),
    }));
  }

  function matrixLegend(edges) {
    const steps = countSteps(Math.max(0, ...edges.map((e) => e.count)));
    const items = steps.map(({ color, upTo }, i) => {
      const from = i ? steps[i - 1].upTo + 1 : 1;
      return [swatch(color), from === upTo ? String(upTo) : `${from}–${upTo}`];
    });
    return legend(items, "Messages from the agent of the row to the one of the column. An empty cell has none.");
  }

  function drawMatrix() {
    const edges = state.report.dialogue.speakMatrix;
    const container = chartRoom("speak-heatmap", edges, "No messages.");
    if (!container) return;
    const froms = [...new Set(edges.map((e) => e.from))].sort();
    const tos = [...new Set(edges.map((e) => e.to))].sort();
    const counts = new Map(edges.map((e) => [`${e.from}|${e.to}`, e.count]));
    const steps = countSteps(Math.max(...edges.map((e) => e.count)));

    const left = 130;
    const top = 76;
    // The name of the last column leans out of it.
    const right = 50;
    const chart = addCanvas(container, `Messages: ${listed(edges.map((e) => `${e.from} to ${receiver(e.to)} ${e.count}`))}`, left + right + 24 * tos.length);
    const { ctx, width, height } = chart;
    const cellW = Math.max(24, (width - left - right) / tos.length);
    const cellH = Math.max(22, (height - top - 10) / froms.length);

    tos.forEach((to, j) => {
      ctx.save();
      ctx.translate(left + j * cellW + cellW / 2, top - 6);
      ctx.rotate(-Math.PI / 4);
      write(ctx, short(receiver(to), 14), 0, 0);
      ctx.restore();
    });
    froms.forEach((from, i) => {
      const y = top + i * cellH;
      write(ctx, short(from, 18), left - 8, y + cellH / 2 + 4, { color: INK.text, align: "right" });
      tos.forEach((to, j) => {
        const count = counts.get(`${from}|${to}`) || 0;
        const step = count ? steps.find(({ upTo }) => count <= upTo) : null;
        ctx.fillStyle = step ? step.color : "#161b22";
        ctx.fillRect(left + j * cellW + 1, y + 1, cellW - 2, cellH - 2);
        if (step) write(ctx, String(count), left + j * cellW + cellW / 2, y + cellH / 2 + 4, { color: step.ink, align: "center" });
      });
    });

    explain(chart, (x, y) => {
      const [i, j] = [Math.floor((y - top) / cellH), Math.floor((x - left) / cellW)];
      if (!froms[i] || !tos[j]) return null;
      return {
        lines: [`${froms[i]} to ${receiver(tos[j])}`, plural(counts.get(`${froms[i]}|${tos[j]}`) || 0, "message")],
        box: [left + j * cellW, top + i * cellH, cellW, cellH],
      };
    });
  }

  // ── Utilities ──────────────────────────────────────────────────────
  function computeTopTools(report) {
    const map = new Map();
    const actions = report?.rawActions || [];
    for (const action of actions) {
      if (action.actionType !== "tool_call") continue;
      const payload = action.payload || {};
      const results = Array.isArray(payload.toolResults) ? payload.toolResults : [];
      if (results.length === 0) {
        const fallback = "unknown_tool";
        map.set(fallback, (map.get(fallback) || 0) + 1);
      }
      for (const result of results) {
        const name = result?.toolName || result?.name || "unknown_tool";
        map.set(name, (map.get(name) || 0) + 1);
      }
    }
    return [...map.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);
  }

  /** For a part that scrolls on its own: the keyboard can reach it, and a screen reader says what it is. */
  const scrolls = (name) => `tabindex="0" role="region" aria-label="${esc(name)}"`;

  function esc(str) {
    if (str == null) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  addEventListener("resize", () => render({ redraw: true }));

  addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.panel && !event.defaultPrevented) showPanel(null);
  });

  const placeOnPage = () => JSON.stringify([state.page, state.reportSubTab, state.perception.agentId]);

  // The buttons of the browser, or an address typed by hand.
  addEventListener("popstate", () => {
    if (takeToken()) {
      location.reload();
      return;
    }
    const before = placeOnPage();
    const run = readAddress();
    if (run) changeRun(run);
    // Only the panel is another one: the page stays where it is.
    if (!run && placeOnPage() === before) arriveAtPanel();
    else arrive(run);
  });

  // ── Init ───────────────────────────────────────────────────────────
  const asked = readAddress();
  state.selectedWorldId = asked?.worldId ?? "";
  state.selectedRunId = asked?.runId ?? "";
  loadCapabilities().then(loadPage);
  loadWorlds();
  setInterval(() => {
    if (state.page === "report") loadReport();
    if (state.page === "worlds") loadWorlds();
    if (state.page === "dashboard") {
      loadChanges();
      loadTuning();
    }
    if (state.page === "perception") loadPerception();
  }, 5000);
  render();
})();
