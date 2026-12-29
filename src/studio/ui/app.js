/* WorldSim Studio — Vanilla JS SPA */
/* global io */

(function () {
  "use strict";

  // ── State ──────────────────────────────────────────────────────────
  const state = {
    page: "dashboard",
    agentDetailId: null,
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
    tuningAgents: [],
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
  const PAGES = ["agents", "events", "why", "perception", "graph", "scenarios", "report", "worlds", "conversations", "search", "setup"];
  const REPORT_SECTIONS = ["overview", "network", "dialogue", "shock", "archetypes", "narrative"];

  function urlOf(address) {
    return location.pathname + location.search + (address ? `#${address}` : "");
  }

  function addressOfPage() {
    const { page } = state;
    const parts = {
      page: { dashboard: "", agentDetail: "agents" }[page] ?? page,
      agent: { agentDetail: state.agentDetailId, perception: state.perception.agentId }[page],
      action: page === "why" && state.why.actionId,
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
    if (page === "agents" && agent) state.page = "agentDetail";
    if (page === "why" && !action) state.page = "events";
    state.agentDetailId = agent || null;
    if (page === "why") state.why = { actionId: action, answer: null, error: null };
    if (page === "perception") state.perception.agentId = agent;
    if (page === "report") state.reportSubTab = REPORT_SECTIONS.includes(section) ? section : "overview";
    const onScreen = runId ? runId === state.world?.runId : !worldId || worldId === state.selectedWorldId;
    return onScreen ? null : { worldId, runId };
  }

  // ── Long lists ─────────────────────────────────────────────────────
  // Only one page of a list is in the document, however long the list is.
  const PAGE_ROWS = 100;
  /** Events kept while the newest ones are on screen. */
  const MAX_EVENTS = 1000;

  function pageOf(list, items) {
    const first = state.firstRow[list] || 0;
    return items.slice(first, first + PAGE_ROWS);
  }

  function renderPager(list, total, more = false) {
    if (total <= PAGE_ROWS && !more) return "";
    const first = state.firstRow[list] || 0;
    const last = Math.min(first + PAGE_ROWS, total);
    const what = list.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
    return `
      <div class="pager">
        <button class="btn btn-sm" id="${list}-previous" aria-label="Previous ${what}" data-list="${list}" data-first="${Math.max(0, first - PAGE_ROWS)}" ${first === 0 ? "disabled" : ""}>Previous</button>
        <span>${first + 1}–${last} of ${total}${more ? "+" : ""}</span>
        <button class="btn btn-sm" id="${list}-next" aria-label="Next ${what}" data-list="${list}" data-first="${first + PAGE_ROWS}" ${last >= total && !more ? "disabled" : ""}>Next</button>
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
  /** `detail` is the agent of `agentDetail` and the action of `why`. `run` is for a run that is not on screen. */
  function navigate(page, detail = null, run = null) {
    state.page = page;
    state.agentDetailId = detail;
    if (page === "why") state.why = { actionId: detail, answer: null, error: null };
    if (run) changeRun(run);
    writeAddress({ step: true });
    arrive(run);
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
    if (page === "agentDetail") loadAgentDetail(state.agentDetailId);
    if (page === "why") loadWhy();
    if (page === "dashboard") loadTuning();
    if (page === "perception") loadPerception();
  }

  // ── Graph loading ──────────────────────────────────────────────────
  async function loadGraph() {
    if (!state.capabilities?.stores?.graph?.connected) return;
    const data = await askRun("/graph");
    state.graph = data;
    render({ redraw: true });
  }

  function renderGraph() {
    const container = document.getElementById("graph-canvas");
    if (!container || !state.graph) return;

    const canvas = addCanvas(container, `Graph of ${state.graph.nodes.length} agents and ${state.graph.relationships.length} relationships. The page of each agent lists its own.`, 0);
    const rect = canvas;
    const ctx = canvas.getContext("2d");
    const nodes = state.graph.nodes.map((n, i) => ({
      ...n,
      x: rect.width / 2 + Math.cos((i / state.graph.nodes.length) * Math.PI * 2) * 180,
      y: rect.height / 2 + Math.sin((i / state.graph.nodes.length) * Math.PI * 2) * 180,
      vx: 0,
      vy: 0,
    }));
    const edges = state.graph.relationships;

    const nodeMap = new Map(nodes.map((n) => [n.id, n]));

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
      for (const edge of edges) {
        const a = nodeMap.get(edge.from);
        const b = nodeMap.get(edge.to);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.sqrt(dx * dx + dy * dy) || 1;
        const force = (dist - 120) * 0.005 * (edge.strength || 0.5);
        a.vx += (dx / dist) * force;
        a.vy += (dy / dist) * force;
        b.vx -= (dx / dist) * force;
        b.vy -= (dy / dist) * force;
      }

      // Center gravity
      for (const node of nodes) {
        node.vx += (rect.width / 2 - node.x) * 0.001;
        node.vy += (rect.height / 2 - node.y) * 0.001;
        node.vx *= 0.9;
        node.vy *= 0.9;
        // Inside, with room for the name.
        node.x = Math.min(Math.max(node.x + node.vx, 40), rect.width - 40);
        node.y = Math.min(Math.max(node.y + node.vy, 24), rect.height - 40);
      }
    }

    function draw() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      // Draw edges
      for (const edge of edges) {
        const a = nodeMap.get(edge.from);
        const b = nodeMap.get(edge.to);
        if (!a || !b) continue;
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = `rgba(88, 166, 255, ${(edge.strength || 0.5) * 0.6})`;
        ctx.lineWidth = Math.max(1, (edge.strength || 0.5) * 3);
        ctx.stroke();

        // Edge label
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        ctx.fillStyle = "#8b949e";
        ctx.font = "10px -apple-system, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(edge.type, mx, my - 4);
      }

      // Draw nodes
      for (const node of nodes) {
        const color = node.role === "control" ? "#bc8cff" : "#58a6ff";
        const statusColor = node.status === "running" ? "#3fb950" :
          node.status === "paused" ? "#d29922" :
          node.status === "stopped" ? "#f85149" : "#8b949e";

        // Node circle
        ctx.beginPath();
        ctx.arc(node.x, node.y, 18, 0, Math.PI * 2);
        ctx.fillStyle = "#161b22";
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();

        // Status dot
        ctx.beginPath();
        ctx.arc(node.x + 12, node.y - 12, 5, 0, Math.PI * 2);
        ctx.fillStyle = statusColor;
        ctx.fill();

        // Label
        ctx.fillStyle = "#e6edf3";
        ctx.font = "12px -apple-system, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(node.name, node.x, node.y + 32);
      }
    }

    let frame = 0;
    function loop() {
      simulate();
      draw();
      frame++;
      if (frame < 200) requestAnimationFrame(loop);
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
        // The other world may not have this agent, and it does not have this action.
        const page = { agentDetail: "agents", why: "events" }[state.page] ?? state.page;
        navigate(page, null, { worldId: event.target.value });
      });
    }
    setPart("status", renderStatus());
    paintControls();

    const typed = typedText();
    const changed = setPart("page", renderPage());
    if (changed) {
      if (paintedPage === state.page) restoreText(typed);
      attachHandlers();
      document.title = `${document.getElementById("page-title").textContent.trim()} - WorldSim Studio`;
    }
    if (paintedPage !== null && paintedPage !== state.page) startOfPage();
    else restoreFocus(focused);
    paintedPage = state.page;
    writeAddress();
    const redraw = changed || redrawCharts;
    redrawCharts = false;
    if (redraw) drawCharts();
  }

  let paintedPage = null;
  const painted = {};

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
    const names = [...focused.attributes].filter(({ name }) => name === "id" || name.startsWith("data-"));
    const same = names.map(({ name, value }) => `[${name}="${value.replace(/["\\]/g, "\\$&")}"]`).join("");
    if (same) document.querySelector(same)?.focus({ preventScroll: true });
    if (document.activeElement === document.body) document.getElementById("page").focus({ preventScroll: true });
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

  /** An empty canvas in place of what the container has. `label` is all that a screen reader gets of it. */
  function addCanvas(container, label, minWidth = CHART_WIDTH) {
    const { width, height } = container.getBoundingClientRect();
    const scrolled = container.scrollLeft;
    const canvas = document.createElement("canvas");
    // Without the border.
    const room = container.clientWidth || width;
    canvas.width = Math.max(room, minWidth);
    // Before the height is read: the scroll bar takes some of it.
    container.style.overflowX = canvas.width > room ? "scroll" : "hidden";
    canvas.height = container.clientHeight || height;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", label);
    container.replaceChildren(canvas);
    container.scrollLeft = scrolled;
    if (canvas.width > room) {
      container.tabIndex = 0;
      container.setAttribute("role", "region");
      container.setAttribute("aria-label", container.closest(".card").querySelector("h2").textContent);
    } else {
      for (const name of ["tabindex", "role", "aria-label"]) container.removeAttribute(name);
    }
    return canvas;
  }

  function drawCharts() {
    if (state.page === "graph") renderGraph();
    if (state.page !== "report" || !state.report) return;
    if (state.reportSubTab === "overview") {
      drawMoodHeatmap();
      drawEnergyChart();
      drawActionBars();
    }
    if (state.reportSubTab === "network") drawNetworkViews();
    if (state.reportSubTab === "dialogue") drawDialogueViews();
    if (state.reportSubTab === "archetypes") drawArchetypeViews();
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
    const current = page === ({ agentDetail: "agents", why: "events" }[state.page] ?? state.page);
    return `<button class="nav-item ${current ? "active" : ""}" data-nav="${page}" ${current ? 'aria-current="page"' : ""} ${disabled ? "disabled" : ""}>
      ${label}
      ${disabled ? '<span class="badge">N/A</span>' : ""}
    </button>`;
  }

  function renderPage() {
    switch (state.page) {
      case "dashboard": return renderDashboard();
      case "agents": return renderAgents();
      case "agentDetail": return renderAgentDetail();
      case "events": return renderEvents();
      case "why": return renderWhy();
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

  function renderDashboard() {
    const w = state.world;
    const agentCount = state.agents.length;
    const activeCount = w?.activeAgents ?? 0;
    const tick = w?.tick ?? 0;
    const status = w?.status ?? "unknown";
    const eventCount = w?.eventCount ?? state.events.length;
    const tuningOutliers = (state.tuningAgents || []).filter((a) => (a.warnings || []).length > 0);

    return `
      <h1 class="section-title" id="page-title">Dashboard</h1>
      <div class="stats-row">
        <div class="stat-card">
          <div class="stat-value">${tick}</div>
          <div class="stat-label">Current Tick</div>
        </div>
        <div class="stat-card">
          <div class="stat-value"><span class="status status-${status}">${status}</span></div>
          <div class="stat-label">World Status</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${agentCount}</div>
          <div class="stat-label">Total Agents</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${activeCount}</div>
          <div class="stat-label">Active Agents</div>
        </div>
        <div class="stat-card">
          <div class="stat-value">${eventCount}</div>
          <div class="stat-label">Events Logged</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Recent Activity</h2>
        </div>
        <div class="event-list">
          ${state.events.slice(0, 10).map(renderEventRow).join("")}
          ${state.events.length === 0 ? '<div class="empty-state"><div class="empty-state-text">No events yet. Start the simulation to see activity.</div></div>' : ""}
        </div>
      </div>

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
              <h2 class="agent-name"><button class="card-button" data-agent-detail="${esc(agent.id)}">${esc(agent.name || agent.id)}</button></h2>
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

  function renderAgentDetail() {
    // Until this one comes, the last one that was open is still here.
    if (agentDetail?.id !== state.agentDetailId) return `<h1 class="section-title" id="page-title">${esc(state.agentDetailId)}</h1><div>Loading...</div>`;
    const a = agentDetail;
    if (a.error) {
      return `
        <button class="back-link" data-nav="agents"><span aria-hidden="true">&larr;</span> Back to Agents</button>
        <h1 class="section-title" id="page-title">${esc(a.id)}</h1>
        <div class="empty-state"><div class="empty-state-text">This agent is not in this run.</div></div>`;
    }

    return `
      <button class="back-link" data-nav="agents"><span aria-hidden="true">&larr;</span> Back to Agents</button>
      <h1 class="section-title" id="page-title">${esc(a.profile?.name || a.id)}</h1>
      <div class="section-subtitle">${esc(a.role)} &middot; <span class="status status-${esc(a.status)}">${esc(a.status)}</span></div>

      ${a.profile ? `
        <div class="card">
          <h2 class="card-title">Profile</h2>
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
        <h2 class="card-title">Internal State</h2>
        <div style="margin-top:8px;font-size:13px">
          <div><span class="agent-state-label">Mood:</span> ${esc(a.state?.mood || "—")}</div>
          <div><span class="agent-state-label">Energy:</span> ${esc(a.state?.energy ?? "—")}</div>
          <div><span class="agent-state-label">Goals:</span> ${(a.state?.goals || []).map((g) => esc(g)).join(", ") || "—"}</div>
        </div>
      </div>

      ${agentObservability ? `
        <div class="card">
          <h2 class="card-title">Observability</h2>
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
            <h2 class="card-title">Memories</h2>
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
            <h2 class="card-title">Relationships</h2>
            <span class="badge">${agentRelationships.length}</span>
          </div>
          ${pageOf("relationships", agentRelationships).map((r) => `
            <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border);font-size:13px">
              <span>${esc(r.from === a.id ? r.to : r.from)}</span>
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
            <h2 class="card-title">State History</h2>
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
          ${pageOf("events", state.events).map(renderEventRow).join("")}
          ${renderPager("events", state.events.length, state.moreEvents)}
          ${state.events.length === 0 ? '<div class="empty-state"><div class="empty-state-text">No events match the current filters.</div></div>' : ""}
        </div>
      </div>
    `;
  }

  function renderEventRow(event) {
    const text = (value) => typeof value === "string" ? value : value ? JSON.stringify(value) : "";
    const { actionType, payload: content } = event.payload || {};
    const payload = (actionType ? `${actionType}: ${text(content)}` : text(event.payload)).slice(0, 200);
    return `
      <div class="event-row">
        <span class="event-tick">${formatSimTime(event)}</span>
        <span class="event-type">${esc(event.type)}</span>
        <span class="event-agent">${esc(event.agentName || event.agentId || "—")}</span>
        <span class="event-payload">${esc(payload)}</span>
        ${whyButton(String(event.type).startsWith("action:") && event.payload?.actionId, `${event.agentName || event.agentId}, ${actionType}, ${formatSimTime(event)}`)}
      </div>
    `;
  }

  // ── Why did they act? ──────────────────────────────────────────────
  // What the journal recorded: nothing here is computed again or guessed.
  function whyButton(actionId, about) {
    return actionId ? `<button class="btn btn-sm why-button" data-why="${esc(actionId)}" aria-label="Why? ${esc(about)}">Why?</button>` : "";
  }

  async function loadWhy() {
    const { actionId } = state.why;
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
      if (typeof value !== "string") return JSON.stringify(value);
      // Agents send what they say as JSON.
      return value.startsWith('"') ? value.slice(1, -1) : value;
    };
    const head = `
      <button class="btn btn-sm btn-quiet" id="why-back">Back</button>
      <h1 class="section-title" id="page-title" style="margin-top:12px">Why did they act?</h1>`;
    if (error) return `${head}<div class="card"><div class="empty-state"><div class="empty-state-text">${esc(error)}</div></div></div>`;
    if (!a) return `${head}<div class="card">Loading ${esc(actionId)}...</div>`;
    const card = (id, title, body, empty) => `
      <div class="card" id="why-${id}">
        <div class="card-header"><h2 class="card-title">${title}</h2></div>
        ${body || `<div class="empty-state-text">${empty}</div>`}
      </div>`;
    const row = (what, content, extra = "") => `
      <div class="event-row">
        <span class="event-type">${esc(what)}</span>
        <span class="event-payload">${esc(content)}</span>
        ${extra}
      </div>`;
    const source = (item) => `T${item.tick} ${item.from}`;
    const mark = (item) => a.respondsTo && item.id === a.respondsTo.stimulusId
      ? `<span class="badge">${a.respondsTo.stated ? "it answers this" : "strongest, taken as the cause"}</span>` : "";
    const { cost, effects, outcome } = a;
    return `${head}
      <div class="section-subtitle">Only what was recorded: what was in front of the agent, not what the model was thinking.</div>
      ${card("action", `${esc(a.agentId)}, tick ${esc(a.tick)}`, row(a.actionType, text(a.payload)))}
      ${card("read", "1. What it read", pageOf("whyRead", a.read).map((item) => row(source(item), text(item.content), mark(item) + whyButton(item.actionId, source(item)))).join("")
        + renderPager("whyRead", a.read.length), "Nothing new: it acted on its own initiative.")}
      ${card("missed", "2. What did not reach it", pageOf("whyMissed", a.missed).map((item) => row(source(item), item.reason.replaceAll("_", " "), whyButton(item.actionId, source(item)))).join("")
        + renderPager("whyMissed", a.missed.length), "Nothing.")}
      ${card("rules", "3. Rules and verdict", row(outcome.tookEffect ? "took effect" : "blocked", [outcome.verdict?.replaceAll("_", " "), outcome.reason, outcome.suggestion].filter(Boolean).join(" - "))
        + a.rules.map((rule) => row(rule.id, [rule.enforcement, rule.instruction].filter(Boolean).join(": "))).join(""))}
      ${card("effects", "4. What followed", effects.tools.map((tool) => row(tool.tool, tool.failed ? `failed: ${text(tool.error)}` : `${text(tool.input)} -> ${text(tool.result)}`)).join("")
        + effects.messages.map((message) => row(`to ${message.to.slice(0, 10).join(", ")}${message.to.length > 10 ? ` and ${message.to.length - 10} more` : ""}`, text(message.content))).join(""),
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
      <div class="graph-container" id="graph-canvas">
        ${!state.graph ? '<div class="empty-state"><div class="empty-state-text">Loading graph...</div></div>' : ""}
      </div>
      ${state.graph ? `<div style="margin-top:12px;font-size:13px;color:var(--text-muted)">${state.graph.nodes.length} nodes &middot; ${state.graph.relationships.length} edges</div>` : ""}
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
        navigate("dashboard", null, { worldId: result.worldId });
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
        navigate("dashboard", null, { worldId: result.worldId });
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
      { id: "overview", label: "Panoramica" },
      { id: "network", label: "Rete" },
      { id: "dialogue", label: "Dialogica" },
      { id: "shock", label: "Impatto policy" },
      { id: "archetypes", label: "Archetipi" },
      { id: "narrative", label: "Narrativa" },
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
        <div class="chart-container" id="mood-heatmap" style="height:${Math.max(200, r.agents.filter(a => a.role !== "control").length * 32 + 60)}px"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Energy Over Time</h2>
        </div>
        <div class="chart-container" id="energy-chart" style="height:280px"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Action Distribution</h2>
        </div>
        <div class="chart-container" id="action-bars" style="height:${Math.max(180, r.agents.filter(a => a.role !== "control").length * 36 + 40)}px"></div>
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
          <h2 class="card-title">Tematiche</h2>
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
          ${!state.topics || state.topics.length === 0 ? '<div class="empty-state"><div class="empty-state-text">Tematiche non ancora analizzate.</div></div>' : ""}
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
          ${pageOf("reportAgents", r.agents.filter(a => a.role !== "control")).map((a) => {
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
          ${renderPager("reportAgents", r.agents.filter(a => a.role !== "control").length)}
        </div>
      </div>
    `;
  }

  function renderNetworkSubTab(r) {
    const net = r.network;
    if (!net) {
      return `<div class="empty-state" style="padding:48px"><div class="empty-state-text">Nessuna analisi di rete disponibile (nessuna relazione tracciata).</div></div>`;
    }
    const topCentrality = [...net.centrality].sort((a, b) => b.eigenvector - a.eigenvector).slice(0, 5);
    const densityLast = net.density.length ? net.density[net.density.length - 1].value : 0;
    const changes = net.relationshipChanges.slice(-20).reverse();
    return `
      <div class="stats-row">
        <div class="stat-card"><div class="stat-value">${(densityLast * 100).toFixed(1)}%</div><div class="stat-label">Densità finale</div></div>
        <div class="stat-card"><div class="stat-value">${(net.reciprocity * 100).toFixed(1)}%</div><div class="stat-label">Reciprocità</div></div>
        <div class="stat-card"><div class="stat-value">${net.communities.length}</div><div class="stat-label">Community</div></div>
        <div class="stat-card"><div class="stat-value">${net.sociogramFinal.edges.length}</div><div class="stat-label">Archi</div></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Top agenti per centralità (eigenvector)</h2>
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
          ${topCentrality.length === 0 ? '<div class="empty-state"><div class="empty-state-text">Grafo vuoto.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h2 class="card-title">Community</h2></div>
        <div class="event-list">
          ${pageOf("communities", net.communities).map((c) => `
            <div class="event-row">
              <span class="event-type">${esc(c.id)}</span>
              <span class="event-agent">${c.members.length} membri</span>
              <span class="event-payload">coesione ${c.cohesion.toFixed(3)} &middot; ${c.members.map(esc).join(", ")}</span>
            </div>
          `).join("")}
          ${renderPager("communities", net.communities.length)}
          ${net.communities.length === 0 ? '<div class="empty-state"><div class="empty-state-text">Nessuna community sopra la soglia.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h2 class="card-title">Homophily</h2></div>
        <div class="event-list">
          ${net.homophily.map((h) => `
            <div class="event-row">
              <span class="event-type">${esc(h.attribute)}</span>
              <span class="event-payload">assortatività ${h.assortativity.toFixed(3)}</span>
            </div>
          `).join("")}
          ${net.homophily.length === 0 ? '<div class="empty-state"><div class="empty-state-text">Attributi insufficienti.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Cambiamenti di relazioni</h2>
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
          ${changes.length === 0 ? '<div class="empty-state"><div class="empty-state-text">Nessun cambiamento registrato.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h2 class="card-title">Densità nel tempo</h2></div>
        <div class="chart-container" id="density-chart" style="height:240px"></div>
      </div>
    `;
  }

  function renderDialogueSubTab(r) {
    const d = r.dialogue;
    if (!d) {
      return `<div class="empty-state" style="padding:48px"><div class="empty-state-text">Nessuna analisi dialogica disponibile.</div></div>`;
    }
    const topResponders = [...d.responseRate].sort((a, b) => b.rate - a.rate).slice(0, 8);
    return `
      <div class="stats-row">
        <div class="stat-card"><div class="stat-value">${d.conversationStats.total}</div><div class="stat-label">Conversazioni</div></div>
        <div class="stat-card"><div class="stat-value">${d.conversationStats.avgTurns.toFixed(1)}</div><div class="stat-label">Turni medi</div></div>
        <div class="stat-card"><div class="stat-value">${d.voiceGini.toFixed(3)}</div><div class="stat-label">Voice Gini</div></div>
        <div class="stat-card"><div class="stat-value">${d.speakMatrix.reduce((s, e) => s + e.count, 0)}</div><div class="stat-label">Messaggi</div></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Distribuzione dei speak per agente</h2>
          ${exportButton("voice", "voice")}
        </div>
        <div class="chart-container" id="voice-chart" style="height:${Math.max(180, d.voiceByAgent.length * 28 + 40)}px"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Chi parla a chi (speakMatrix)</h2>
          ${exportButton("speakMatrix", "speakMatrix")}
        </div>
        <div class="chart-container" id="speak-heatmap" style="height:${Math.max(220, (new Set(d.speakMatrix.map(e => e.from)).size + 1) * 26 + 80)}px"></div>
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
              <span class="event-agent">${rr.speaksOut} speak</span>
              <span class="event-payload">${rr.repliesReceived} risposte &middot; ${(rr.rate * 100).toFixed(1)}%</span>
            </div>
          `).join("")}
          ${topResponders.length === 0 ? '<div class="empty-state"><div class="empty-state-text">Nessun speak diretto tracciato.</div></div>' : ""}
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h2 class="card-title">Lunghezza media messaggi</h2></div>
        <div class="event-list">
          ${pageOf("messageChars", d.avgMessageChars).map((m) => `
            <div class="event-row">
              <span class="event-type">${esc(m.agentId)}</span>
              <span class="event-payload">avg ${m.avg.toFixed(1)} char &middot; σ ${m.stddev.toFixed(1)}</span>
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
      return `<div class="empty-state" style="padding:48px"><div class="empty-state-text">Nessun policy trigger registrato. Chiama recordPolicyTrigger(tick, desc) per attivare questa analisi.</div></div>`;
    }
    const rows = [
      { label: "Mood dominante", pre: (s.pre ? s.pre.avgMood : "—"), post: s.post.avgMood, delta: !s.deltas ? "—" : s.deltas.moodChanged ? "cambiato" : "stabile" },
      { label: "Energia media", pre: s.pre ? s.pre.avgEnergy.toFixed(2) : "—", post: s.post.avgEnergy.toFixed(2), delta: s.deltas ? formatDelta(s.deltas.avgEnergy) : "—" },
      { label: "Speak rate (/tick/agente)", pre: s.pre ? s.pre.speakRate.toFixed(3) : "—", post: s.post.speakRate.toFixed(3), delta: s.deltas ? formatDelta(s.deltas.speakRate) : "—" },
      { label: "Violation rate (/tick)", pre: s.pre ? s.pre.violationRate.toFixed(3) : "—", post: s.post.violationRate.toFixed(3), delta: s.deltas ? formatDelta(s.deltas.violationRate) : "—" },
      { label: "Tool call rate (/tick/agente)", pre: s.pre ? s.pre.toolCallRate.toFixed(3) : "—", post: s.post.toolCallRate.toFixed(3), delta: s.deltas ? formatDelta(s.deltas.toolCallRate) : "—" },
    ];
    return `
      <div class="stats-row">
        <div class="stat-card"><div class="stat-value">T${s.triggerTick}</div><div class="stat-label">Trigger tick</div></div>
        <div class="stat-card"><div class="stat-value">${s.windowTicks}</div><div class="stat-label">Finestra</div></div>
        <div class="stat-card"><div class="stat-value">${s.recoveryTicks == null ? "—" : s.recoveryTicks}</div><div class="stat-label">Recovery ticks</div></div>
      </div>
      ${s.description ? `<div class="section-subtitle">${esc(s.description)}</div>` : ""}
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Pre / Post trigger</h2>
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
      return `<div class="empty-state" style="padding:48px"><div class="empty-state-text">Nessun archetipo calcolato.</div></div>`;
    }
    const grouped = new Map();
    for (const a of arch.perAgent) {
      if (!grouped.has(a.archetype)) grouped.set(a.archetype, []);
      grouped.get(a.archetype).push(a);
    }
    return `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Archetipi per agente</h2>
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
          <h2 class="card-title">Varianza del mood nel tempo</h2>
          ${exportButton("moodVariance", "moodVariance")}
        </div>
        <div class="chart-container" id="mood-variance-chart" style="height:240px"></div>
      </div>

      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Contagio emotivo (correlazione con vicini)</h2>
        </div>
        <div class="chart-container" id="contagion-chart" style="height:240px"></div>
      </div>
    `;
  }

  function renderNarrativeSubTab() {
    const n = state.narrative;
    const quotes = n?.quotes || (n ? [] : []);
    return `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Narrativa LLM</h2>
          <div style="display:flex;gap:6px">
            <button class="btn btn-sm" id="narrative-generate" ${!state.reportRunId ? "disabled" : ""}>${state.narrativeLoading ? "Generazione..." : (n ? "Rigenera" : "Genera narrativa")}</button>
          </div>
        </div>
        ${!state.reportRunId ? `<div class="empty-state"><div class="empty-state-text">Seleziona un mondo per generare la narrativa.</div></div>` : ""}
        ${n ? `
          <div class="event-list">
            ${n.arc.map((a) => `
              <div class="event-row">
                <span class="event-type">${esc(a.phase)}</span>
                <span class="event-payload">${esc(a.summary)}</span>
              </div>
            `).join("")}
          </div>
        ` : (state.reportRunId ? `<div class="empty-state"><div class="empty-state-text">Nessuna narrativa generata. Clicca "Genera narrativa".</div></div>` : "")}
      </div>

      ${n && n.perAgentArc?.length ? `
        <div class="card">
          <div class="card-header"><h2 class="card-title">Archi per agente</h2></div>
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
          <div class="card-header"><h2 class="card-title">Citazioni emblematiche</h2></div>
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
  // The words of src/analysis/moodValence.ts, and a few more.
  const MOOD_COLORS = {
    neutral: "#8b949e", neutro: "#8b949e", neutra: "#8b949e",
    happy: "#3fb950", felice: "#3fb950", contento: "#3fb950", contenta: "#3fb950",
    sad: "#6e7681", triste: "#6e7681",
    angry: "#f85149", arrabbiato: "#f85149", arrabbiata: "#f85149", furioso: "#f85149", furiosa: "#f85149",
    anxious: "#d29922", ansioso: "#d29922", ansiosa: "#d29922", preoccupato: "#d29922",
    excited: "#58a6ff", eccitato: "#58a6ff", eccitata: "#58a6ff", entusiasta: "#58a6ff",
    frustrated: "#f0883e", frustrato: "#f0883e", frustrata: "#f0883e",
    calm: "#56d364", calmo: "#56d364", calma: "#56d364", sereno: "#56d364", serena: "#56d364",
    curious: "#bc8cff", curioso: "#bc8cff", curiosa: "#bc8cff",
    worried: "#d29922", preoccupata: "#d29922",
    determined: "#58a6ff", determinato: "#58a6ff", determinata: "#58a6ff",
    hopeful: "#56d364", speranzoso: "#56d364", speranzosa: "#56d364",
    resigned: "#6e7681", rassegnato: "#6e7681", rassegnata: "#6e7681",
    irritated: "#f0883e", irritato: "#f0883e", irritata: "#f0883e",
    thoughtful: "#bc8cff", riflessivo: "#bc8cff", riflessiva: "#bc8cff",
    optimistic: "#3fb950", ottimista: "#3fb950",
    pessimistic: "#6e7681", pessimista: "#6e7681",
  };

  function drawMoodHeatmap() {
    const container = document.getElementById("mood-heatmap");
    if (!container || !state.report) return;

    const agents = state.report.agents.filter((a) => a.role !== "control");
    if (agents.length === 0) return;

    const canvas = addCanvas(container, `Mood of ${agents.length} agents from tick 0 to tick ${state.report.summary.totalTicks}. The per-agent summary has the last one.`);
    const ctx = canvas.getContext("2d");
    const labelWidth = 120;
    const topMargin = 30;
    const cellH = Math.min(28, (canvas.height - topMargin - 10) / agents.length);
    const maxTick = state.report.summary.totalTicks;
    const chartW = canvas.width - labelWidth - 20;
    // A run is measured before its first tick, as tick 0, and at the end of each one.
    const cellW = chartW / (maxTick + 1);
    const gap = cellW > 4 ? 1 : 0;

    // Header ticks
    ctx.fillStyle = "#8b949e";
    ctx.font = "10px -apple-system, sans-serif";
    ctx.textAlign = "center";
    const tickStep = Math.max(1, Math.floor(maxTick / 15));
    for (let t = 0; t <= maxTick; t += tickStep) {
      ctx.fillText("T" + t, labelWidth + t * cellW + cellW / 2, topMargin - 8);
    }

    // Rows
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      const y = topMargin + i * cellH;

      // Label
      ctx.fillStyle = "#e6edf3";
      ctx.font = "11px -apple-system, sans-serif";
      ctx.textAlign = "right";
      ctx.fillText(a.name.length > 14 ? a.name.slice(0, 13) + "..." : a.name, labelWidth - 8, y + cellH / 2 + 4);

      // Cells
      const moodMap = new Map(a.moodTrajectory.map((s) => [s.tick, s.mood]));
      for (let t = 0; t <= maxTick; t++) {
        const mood = moodMap.get(t);
        if (!mood) continue;
        const x = labelWidth + t * cellW + gap;
        const color = MOOD_COLORS[mood.toLowerCase()];
        ctx.globalAlpha = 0.85;
        if (color) {
          ctx.fillStyle = color;
          ctx.fillRect(x, y + 1, cellW - 2 * gap, cellH - 2);
        } else {
          // A mood without a colour of its own is only outlined.
          ctx.strokeStyle = "#8b949e";
          ctx.strokeRect(x + 0.5, y + 1.5, cellW - 2 * gap - 1, cellH - 3);
        }
        ctx.globalAlpha = 1.0;
      }
    }
  }

  function drawEnergyChart() {
    const container = document.getElementById("energy-chart");
    if (!container || !state.report) return;

    const agents = state.report.agents.filter((a) => a.role !== "control");
    if (agents.length === 0) return;

    const canvas = addCanvas(container, `Energy of ${agents.length} agents from tick 0 to tick ${state.report.summary.totalTicks}. The per-agent summary has the last value.`);
    const ctx = canvas.getContext("2d");
    const leftMargin = 50;
    const bottomMargin = 30;
    const topMargin = 20;
    const chartW = canvas.width - leftMargin - 20;
    const chartH = canvas.height - topMargin - bottomMargin;
    const maxTick = Math.max(1, state.report.summary.totalTicks);

    // Axes
    ctx.strokeStyle = "#30363d";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(leftMargin, topMargin);
    ctx.lineTo(leftMargin, topMargin + chartH);
    ctx.lineTo(leftMargin + chartW, topMargin + chartH);
    ctx.stroke();

    // Y-axis labels
    ctx.fillStyle = "#8b949e";
    ctx.font = "10px -apple-system, sans-serif";
    ctx.textAlign = "right";
    for (let v = 0; v <= 100; v += 25) {
      const y = topMargin + chartH - (v / 100) * chartH;
      ctx.fillText(String(v), leftMargin - 6, y + 3);
      ctx.strokeStyle = "#21262d";
      ctx.beginPath();
      ctx.moveTo(leftMargin, y);
      ctx.lineTo(leftMargin + chartW, y);
      ctx.stroke();
    }

    // X-axis labels
    ctx.textAlign = "center";
    const tickStep = Math.max(1, Math.floor(maxTick / 10));
    for (let t = 0; t <= maxTick; t += tickStep) {
      const x = leftMargin + (t / maxTick) * chartW;
      ctx.fillText("T" + t, x, topMargin + chartH + 16);
    }

    // Lines per agent
    const lineColors = ["#58a6ff", "#3fb950", "#f0883e", "#bc8cff", "#f85149", "#d29922", "#56d364", "#8b949e", "#ff7b72", "#79c0ff"];
    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      const color = lineColors[i % lineColors.length];
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      let started = false;
      for (const snap of a.energyTrajectory) {
        const x = leftMargin + (snap.tick / maxTick) * chartW;
        const y = topMargin + chartH - (snap.energy / 100) * chartH;
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();

      // Legend dot
      const legendY = topMargin + 4 + i * 14;
      ctx.fillStyle = color;
      ctx.fillRect(leftMargin + chartW - 130, legendY, 8, 8);
      ctx.fillStyle = "#e6edf3";
      ctx.font = "10px -apple-system, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(a.name.length > 12 ? a.name.slice(0, 11) + "..." : a.name, leftMargin + chartW - 118, legendY + 8);
    }
  }

  function drawActionBars() {
    const container = document.getElementById("action-bars");
    if (!container || !state.report) return;

    const agents = state.report.agents.filter((a) => a.role !== "control");
    if (agents.length === 0) return;

    const canvas = addCanvas(container, `Actions of each agent: ${listed(agents.map((a) => `${a.name} ${a.totalActions}`))}`);
    const ctx = canvas.getContext("2d");
    const leftMargin = 120;
    const rightMargin = 100;
    const topMargin = 20;
    const barH = Math.min(24, (canvas.height - topMargin - 10) / agents.length);
    const chartW = canvas.width - leftMargin - rightMargin;

    const categories = ["speak", "observe", "interact", "tool_call", "finish"];
    const catColors = { speak: "#58a6ff", observe: "#8b949e", interact: "#3fb950", tool_call: "#bc8cff", finish: "#6e7681" };
    const maxActions = Math.max(1, ...agents.map((a) => a.totalActions));

    // Legend
    ctx.font = "10px -apple-system, sans-serif";
    ctx.textAlign = "left";
    let legendX = leftMargin;
    for (const cat of categories) {
      ctx.fillStyle = catColors[cat];
      ctx.fillRect(legendX, 4, 10, 10);
      ctx.fillStyle = "#e6edf3";
      ctx.fillText(cat, legendX + 14, 13);
      legendX += ctx.measureText(cat).width + 28;
    }

    for (let i = 0; i < agents.length; i++) {
      const a = agents[i];
      const y = topMargin + i * barH;

      // Label
      ctx.fillStyle = "#e6edf3";
      ctx.font = "11px -apple-system, sans-serif";
      ctx.textAlign = "right";
      ctx.fillText(a.name.length > 14 ? a.name.slice(0, 13) + "..." : a.name, leftMargin - 8, y + barH / 2 + 4);

      // Stacked bar
      let x = leftMargin;
      for (const cat of categories) {
        const count = a.actions[cat] || 0;
        const w = (count / maxActions) * chartW;
        ctx.fillStyle = catColors[cat];
        ctx.fillRect(x, y + 2, w, barH - 4);
        x += w;
      }

      // Total
      ctx.fillStyle = "#8b949e";
      ctx.font = "10px -apple-system, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(String(a.totalActions), x + 6, y + barH / 2 + 3);
    }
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

  function attachHandlers() {
    attachNav(document.getElementById("page"));

    document.querySelectorAll("[data-list]").forEach((el) => {
      el.addEventListener("click", () => turnPage(el.getAttribute("data-list"), Number(el.getAttribute("data-first"))));
    });

    // Agent detail click
    document.querySelectorAll("[data-agent-detail]").forEach((el) => {
      el.addEventListener("click", () => {
        const id = el.getAttribute("data-agent-detail");
        if (id) navigate("agentDetail", id);
      });
    });

    document.querySelectorAll("[data-why]").forEach((el) => {
      el.addEventListener("click", () => navigate("why", el.getAttribute("data-why")));
    });
    document.getElementById("why-back")?.addEventListener("click", () => {
      // Opened by its address, it has nothing of Studio before it.
      if (history.state?.step) history.back();
      else navigate("events");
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
        navigate("dashboard", null, { worldId: el.getAttribute("data-world"), runId: el.getAttribute("data-open-run") });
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
  function drawNetworkViews() {
    const net = state.report?.network;
    if (!net) return;
    drawLineSeries("density-chart", net.density.map((p) => ({ x: p.tick, y: p.value })), {
      label: "density",
      yFormatter: (v) => (v * 100).toFixed(1) + "%",
    });
  }

  function drawDialogueViews() {
    const d = state.report?.dialogue;
    if (!d) return;
    drawBars("voice-chart", d.voiceByAgent.map((v) => ({ label: v.agentId, value: v.speaks })));
    drawMatrixHeatmap("speak-heatmap", d.speakMatrix);
  }

  function drawArchetypeViews() {
    const arch = state.report?.archetypes;
    if (!arch) return;
    drawLineSeries("mood-variance-chart", arch.moodVarianceByTick.map((p) => ({ x: p.tick, y: p.variance })), { label: "variance" });
    drawLineSeries("contagion-chart", arch.emotionalContagion.map((p) => ({ x: p.tick, y: p.correlationNeighbors })), { label: "r", yRange: [-1, 1] });
  }

  function drawLineSeries(elementId, points, opts = {}) {
    const container = document.getElementById(elementId);
    if (!container) return;
    if (!points || points.length === 0) {
      container.innerHTML = '<div class="empty-state"><div class="empty-state-text">Dati non disponibili.</div></div>';
      return;
    }
    const fmt = opts.yFormatter || ((v) => v.toFixed(2));
    const canvas = addCanvas(container, `${opts.label} by tick: ${fmt(points[0].y)} at tick ${points[0].x}, ${fmt(points.at(-1).y)} at tick ${points.at(-1).x}`);
    const ctx = canvas.getContext("2d");

    const padding = { top: 20, right: 20, bottom: 28, left: 48 };
    const chartW = canvas.width - padding.left - padding.right;
    const chartH = canvas.height - padding.top - padding.bottom;
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const xMin = Math.min(...xs);
    const xMax = Math.max(...xs);
    const yRange = opts.yRange || [Math.min(0, ...ys), Math.max(0.0001, ...ys)];
    const yMin = yRange[0];
    const yMax = yRange[1];

    ctx.strokeStyle = "#30363d";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padding.left, padding.top);
    ctx.lineTo(padding.left, padding.top + chartH);
    ctx.lineTo(padding.left + chartW, padding.top + chartH);
    ctx.stroke();

    ctx.fillStyle = "#8b949e";
    ctx.font = "11px monospace";
    ctx.fillText(fmt(yMax), 4, padding.top + 8);
    ctx.fillText(fmt(yMin), 4, padding.top + chartH);
    ctx.fillText("t=" + xMin, padding.left, canvas.height - 6);
    ctx.fillText("t=" + xMax, padding.left + chartW - 30, canvas.height - 6);

    ctx.strokeStyle = "#58a6ff";
    ctx.lineWidth = 2;
    ctx.beginPath();
    points.forEach((p, i) => {
      const px = padding.left + (xMax === xMin ? 0 : ((p.x - xMin) / (xMax - xMin)) * chartW);
      const py = padding.top + chartH - ((p.y - yMin) / (yMax - yMin || 1)) * chartH;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    });
    ctx.stroke();
  }

  function drawBars(elementId, items) {
    const container = document.getElementById(elementId);
    if (!container) return;
    if (!items || items.length === 0) {
      container.innerHTML = '<div class="empty-state"><div class="empty-state-text">Nessun dato.</div></div>';
      return;
    }
    const canvas = addCanvas(container, listed(items.map(({ label, value }) => `${label} ${value}`)));
    const ctx = canvas.getContext("2d");

    const labelWidth = 140;
    const max = Math.max(1, ...items.map((i) => i.value));
    const rowH = Math.min(24, (canvas.height - 20) / items.length);
    items.forEach((item, i) => {
      const y = 10 + i * rowH;
      ctx.fillStyle = "#c9d1d9";
      ctx.font = "12px monospace";
      ctx.textBaseline = "middle";
      ctx.fillText(item.label.slice(0, 18), 6, y + rowH / 2);
      const barW = ((canvas.width - labelWidth - 40) * item.value) / max;
      ctx.fillStyle = "#58a6ff";
      ctx.fillRect(labelWidth, y + 2, Math.max(0, barW), rowH - 4);
      ctx.fillStyle = "#8b949e";
      ctx.fillText(String(item.value), labelWidth + barW + 6, y + rowH / 2);
    });
  }

  function drawMatrixHeatmap(elementId, edges) {
    const container = document.getElementById(elementId);
    if (!container) return;
    if (!edges || edges.length === 0) {
      container.innerHTML = '<div class="empty-state"><div class="empty-state-text">Nessun messaggio.</div></div>';
      return;
    }
    const froms = [...new Set(edges.map((e) => e.from))].sort();
    const tos = [...new Set(edges.map((e) => e.to))].sort();
    const counts = new Map();
    let maxCount = 0;
    for (const e of edges) {
      counts.set(`${e.from}|${e.to}`, e.count);
      if (e.count > maxCount) maxCount = e.count;
    }

    const canvas = addCanvas(container, `Messages: ${listed(edges.map((e) => `${e.from} to ${e.to} ${e.count}`))}`, 136 + 24 * tos.length);
    const ctx = canvas.getContext("2d");

    const leftLabel = 120;
    const topLabel = 70;
    const cellW = Math.max(24, (canvas.width - leftLabel - 16) / tos.length);
    const cellH = Math.max(22, (canvas.height - topLabel - 10) / froms.length);

    ctx.font = "11px monospace";
    ctx.fillStyle = "#8b949e";
    for (let i = 0; i < tos.length; i++) {
      const x = leftLabel + i * cellW + cellW / 2;
      ctx.save();
      ctx.translate(x, topLabel - 6);
      ctx.rotate(-Math.PI / 4);
      ctx.fillText((tos[i] || "").slice(0, 10), 0, 0);
      ctx.restore();
    }
    ctx.fillStyle = "#c9d1d9";
    for (let i = 0; i < froms.length; i++) {
      ctx.fillText((froms[i] || "").slice(0, 12), 6, topLabel + i * cellH + cellH / 2 + 4);
    }

    for (let i = 0; i < froms.length; i++) {
      for (let j = 0; j < tos.length; j++) {
        const c = counts.get(`${froms[i]}|${tos[j]}`) || 0;
        const intensity = c === 0 ? 0 : Math.min(1, c / maxCount);
        ctx.fillStyle = intensity === 0
          ? "#161b22"
          : `rgba(88,166,255,${0.15 + intensity * 0.8})`;
        ctx.fillRect(leftLabel + j * cellW + 2, topLabel + i * cellH + 2, cellW - 4, cellH - 4);
        if (c > 0) {
          ctx.fillStyle = intensity > 0.5 ? "#0d1117" : "#c9d1d9";
          ctx.fillText(String(c), leftLabel + j * cellW + cellW / 2 - 4, topLabel + i * cellH + cellH / 2 + 4);
        }
      }
    }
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

  // The buttons of the browser, or an address typed by hand.
  addEventListener("popstate", () => {
    if (takeToken()) {
      location.reload();
      return;
    }
    const run = readAddress();
    if (run) changeRun(run);
    arrive(run);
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
    if (state.page === "dashboard") loadTuning();
    if (state.page === "perception") loadPerception();
  }, 5000);
  render();
})();
