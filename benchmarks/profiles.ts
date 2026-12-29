import { cpus, totalmem, version as osVersion } from "node:os";
import { readFileSync } from "node:fs";
import { MessageRouter } from "../src/agents/internal/MessageRouter.js";
import { WorldEngine } from "../src/engine/WorldEngine.js";
import type { ChatOptions, LLMAdapter, LLMResponse } from "../src/llm/LLMAdapter.js";
import { OpenAICompatAdapter } from "../src/llm/OpenAICompatAdapter.js";
import { estimateRequestTokens } from "../src/llm/estimateTokens.js";
import { LocationIndex } from "../src/location/LocationIndex.js";
import { MessageBus } from "../src/messaging/MessageBus.js";
import { PerceptionEngine } from "../src/perception/PerceptionEngine.js";
import { StimulusBus } from "../src/perception/StimulusBus.js";
import { InMemoryGraphStore } from "../src/stores/InMemoryGraphStore.js";
import { InMemoryMemoryStore } from "../src/stores/InMemoryMemoryStore.js";
import type { AgentMessage } from "../src/types/AgentTypes.js";
import type { AgentTool } from "../src/types/PluginTypes.js";
import type { WorldConfig } from "../src/types/WorldTypes.js";
import type { SenseConfig } from "../src/types/PerceptionTypes.js";
import { BenchmarkLLMAdapter, measureOfflineRun, measureRun, percentile } from "./helpers.js";

/**
 * - `router`: who hears what, and nothing else. No engine and no model.
 * - `mock`: the whole engine on a model that answers in 5 ms. It measures the engine.
 * - `real`: the whole system on a real model. It measures mostly the model.
 */
export type Profile = "router" | "mock" | "real";

export interface Workload {
  agents: number;
  ticks: number;
  /** Side of the square the agents stand in. They hear at 50 m. */
  sideKm: number;
  /** Share of the agents that take a turn at each tick. */
  activeShare: number;
  /** Share of the turns in which the agent speaks. The real model decides by itself. */
  speakShare: number;
  /** Past conversations each agent remembers at the start. The router has none. */
  history: number;
  /** Tools each agent has. The router has none. */
  tools: number;
}

export const BASE: Record<Profile, Workload> = {
  router: { agents: 1000, ticks: 5, sideKm: 0.5, activeShare: 1, speakShare: 0.5, history: 0, tools: 0 },
  mock: { agents: 200, ticks: 20, sideKm: 0.5, activeShare: 0.5, speakShare: 0.5, history: 0, tools: 0 },
  real: { agents: 6, ticks: 3, sideKm: 0.05, activeShare: 1, speakShare: 0, history: 0, tools: 0 },
};

/** The base, and then the base with one thing changed at a time. */
export function variations(profile: Profile): { name: string; workload: Workload }[] {
  const base = BASE[profile];
  const vary = (name: string, change: Partial<Workload>) => ({ name, workload: { ...base, ...change } });
  const all = [
    vary("base", {}),
    vary("dense", { sideKm: base.sideKm / 5 }),
    vary("sparse", { sideKm: base.sideKm * 10 }),
    vary("few active", { activeShare: base.activeShare / 5 }),
    vary("everyone speaks", { speakShare: 1 }),
    vary("long history", { history: 50 }),
    vary("15 tools", { tools: 15 }),
    vary("1,000 agents", { agents: 1000 }),
  ];
  const unused: Record<Profile, string[]> = {
    // Its base has 1,000 agents already.
    router: ["long history", "15 tools", "1,000 agents"],
    mock: [],
    real: ["everyone speaks", "dense", "sparse", "1,000 agents"],
  };
  return all.filter(({ name }) => !unused[profile].includes(name));
}

const HEARING: SenseConfig[] = [{ channel: "sound", radiusKm: 0.05 }, { channel: "language" }];

/** The same numbers at every run. */
function createRandom(seed = 7): () => number {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

function placeAgents(index: LocationIndex, { agents, sideKm }: Workload, random: () => number): void {
  for (let i = 0; i < agents; i++) {
    index.update(`agent-${i}`, { latitude: 45 + (random() * sideKm) / 111, longitude: 9 + (random() * sideKm) / 78 });
  }
}

const rounded = (value: number, digits = 2): number => Number(value.toFixed(digits));

export interface RouterResult {
  utterances: number;
  /** How many times the router checked if an agent hears an utterance. It does not depend on the machine. */
  evaluations: number;
  deliveries: number;
  msPerUtterance: { p50: number; p95: number };
}

export async function runRouter(workload: Workload): Promise<RouterResult> {
  const random = createRandom();
  const locationIndex = new LocationIndex();
  placeAgents(locationIndex, workload, random);
  const perceptionEngine = new PerceptionEngine({ locationIndex, defaultSenses: HEARING });
  for (let i = 0; i < workload.agents; i++) perceptionEngine.registerAgent(`agent-${i}`);
  locationIndex.setCellSize(perceptionEngine.suggestCellSizeKm()!);

  let evaluations = 0;
  const evaluate = perceptionEngine["evaluate"];
  perceptionEngine["evaluate"] = function (...args) {
    evaluations++;
    return evaluate.apply(this, args);
  };

  const stimulusBus = new StimulusBus();
  stimulusBus.setPublishListener((stimulus) => perceptionEngine.recordReception(stimulus));
  const bus = new MessageBus();
  const router = new MessageRouter(bus, { stimulusBus, perceptionEngine, locationIndex });
  const times: number[] = [];
  let deliveries = 0;
  for (let tick = 1; tick <= workload.ticks; tick++) {
    stimulusBus.newTick(tick);
    bus.newTick(tick);
    const speakers = Math.round(workload.agents * workload.activeShare * workload.speakShare);
    for (let i = 0; i < speakers; i++) {
      const agentId = `agent-${Math.floor(random() * workload.agents)}`;
      const start = performance.now();
      const receipt = await router.publish(agentId, { agentId, actionType: "speak", payload: "hello", tick }, tick, false);
      times.push(performance.now() - start);
      deliveries += receipt.recipients.length;
    }
  }
  return {
    utterances: times.length,
    evaluations,
    deliveries,
    msPerUtterance: { p50: rounded(percentile(times, 50), 3), p95: rounded(percentile(times, 95), 3) },
  };
}

/** Speaks in a fixed share of its answers. */
export class SpeakingModel extends BenchmarkLLMAdapter {
  inputTokens = 0;
  private readonly random = createRandom(11);

  constructor(private readonly speakShare: number) { super(); }

  override chatWithTools(messages: AgentMessage[], tools: AgentTool[], options?: ChatOptions): Promise<LLMResponse> {
    this.inputTokens += estimateRequestTokens([], tools);
    return this.chat(messages, options);
  }

  override async chat(messages: AgentMessage[], options?: ChatOptions): Promise<LLMResponse> {
    this.inputTokens += estimateRequestTokens(messages);
    const actionType = this.random() < this.speakShare ? "speak" : "observe";
    return { ...await super.chat(messages, options), content: `{"actionType":"${actionType}","content":"hello"}` };
  }
}

export async function createWorld(workload: Workload, llm: LLMAdapter, config: Partial<WorldConfig> = {}): Promise<WorldEngine> {
  const memoryStore = new InMemoryMemoryStore();
  const engine = new WorldEngine({
    worldId: "benchmark",
    maxTicks: workload.ticks,
    maxConcurrentAgents: 50,
    llm: { baseURL: "http://unused.test", apiKey: "unused", model: "benchmark" },
    adapterFactory: () => llm,
    interaction: { mode: "perception", defaultSenses: HEARING },
    memoryStore,
    graphStore: new InMemoryGraphStore(),
    ...config,
  });
  placeAgents(engine.getLocationIndex(), workload, createRandom());
  const tools: AgentTool[] = Array.from({ length: workload.tools }, (_, i) => ({
    name: `look_at_place_${i}`,
    description: `Says what can be seen in place number ${i} of the village.`,
    effect: "read",
    inputSchema: { type: "object", properties: { detail: { type: "string", description: "What to look for" } } },
    execute: async () => "Nothing unusual.",
  }));
  for (let i = 0; i < workload.agents; i++) {
    const id = `agent-${i}`;
    engine.addAgent({
      id,
      role: "person",
      name: `Agent ${i}`,
      iterationsPerTick: 1,
      // Without it an agent that hears nothing may not call the model.
      alwaysThink: true,
      tools,
      profile: { name: `Agent ${i}`, personality: ["curious"], goals: ["talk with the neighbours"], profession: "farmer" },
      ...(workload.activeShare < 1 ? { schedule: { activeTickRatio: workload.activeShare } } : {}),
    });
    for (let past = 0; past < workload.history; past++) {
      await memoryStore.save({
        id: `${id}-${past}`, agentId: id, tick: 0, type: "conversation", timestamp: new Date(0),
        content: `Conversation ${past}: the neighbours talked about the harvest, the water and the market.`,
      });
    }
  }
  return engine;
}

export interface MockResult {
  turns: number;
  modelCalls: number;
  /** Estimated, about one for every 4 characters. */
  inputTokensPerCall: number;
  msPerTick: { p50: number; p95: number };
}

export async function runMock(workload: Workload): Promise<MockResult> {
  const model = new SpeakingModel(workload.speakShare);
  const engine = await createWorld(workload, model);
  const { tickTimesMs } = await measureOfflineRun(engine);
  return {
    turns: countDecisions(engine),
    modelCalls: model.callCount,
    inputTokensPerCall: Math.round(model.inputTokens / Math.max(1, model.callCount)),
    msPerTick: { p50: rounded(percentile(tickTimesMs, 50)), p95: rounded(percentile(tickTimesMs, 95)) },
  };
}

function countDecisions(engine: WorldEngine): number {
  return engine.getEventLog().filter((event) =>
    event.type === "action:executed" && (event.payload as { actionType?: string }).actionType !== "perceive").length;
}

export interface SpendingLimit {
  maxCostUsd: number;
  /** Prices for a million tokens. Zero for a local model. */
  inputPriceUsd: number;
  outputPriceUsd: number;
  /** Longest answer. A model that reasons needs more. Default: 300. */
  maxAnswerTokens?: number;
}

export interface RealModel extends SpendingLimit {
  baseURL: string;
  apiKey: string;
  model: string;
}

/** Longest answer, in tokens. The limit needs one to know what a call can cost. */
const MAX_ANSWER_TOKENS = 300;
const MAX_RETRIES = 2;

export class SpendingLimitError extends Error {}

/**
 * Refuses a call that could take the run over its limit. Until a call ends it counts for the most
 * it can cost: two characters per token, the longest answer and every retry. A call that fails, or
 * whose usage is not reported, keeps counting for that much.
 */
export class SpendingGuard implements LLMAdapter {
  spentUsd = 0;
  reached = false;
  readonly latencies: number[] = [];
  inputTokens = 0;
  outputTokens = 0;
  callsWithoutUsage = 0;
  private reservedUsd = 0;

  constructor(private readonly inner: LLMAdapter, private readonly limit: SpendingLimit) {}

  private get maxAnswerTokens(): number {
    return this.limit.maxAnswerTokens ?? MAX_ANSWER_TOKENS;
  }

  chat(messages: AgentMessage[], options?: ChatOptions): Promise<LLMResponse> {
    return this.spend(messages, [], () => this.inner.chat(messages, { ...options, maxTokens: this.maxAnswerTokens }));
  }

  chatWithTools(messages: AgentMessage[], tools: AgentTool[], options?: ChatOptions): Promise<LLMResponse> {
    return this.spend(messages, tools, () =>
      this.inner.chatWithTools(messages, tools, { ...options, maxTokens: this.maxAnswerTokens }));
  }

  private cost(input: number, output: number): number {
    return (input * this.limit.inputPriceUsd + output * this.limit.outputPriceUsd) / 1_000_000;
  }

  private async spend(messages: AgentMessage[], tools: AgentTool[], call: () => Promise<LLMResponse>): Promise<LLMResponse> {
    const most = this.cost(estimateRequestTokens(messages, tools) * 2, this.maxAnswerTokens) * (MAX_RETRIES + 1);
    if (this.reached || this.spentUsd + this.reservedUsd + most > this.limit.maxCostUsd) {
      this.reached = true;
      throw new SpendingLimitError(`The next call could take the run over ${this.limit.maxCostUsd} USD.`);
    }
    this.reservedUsd += most;
    let cost = most;
    try {
      const start = performance.now();
      const response = await call();
      this.latencies.push(performance.now() - start);
      if (response.usage) {
        this.inputTokens += response.usage.inputTokens;
        this.outputTokens += response.usage.outputTokens;
        cost = this.cost(response.usage.inputTokens, response.usage.outputTokens);
      } else {
        this.callsWithoutUsage++;
      }
      return response;
    } finally {
      this.reservedUsd -= most;
      this.spentUsd += cost;
    }
  }
}

export interface RealResult {
  stoppedBy: "end" | "spending limit";
  modelCalls: number;
  /** HTTP requests, retries included. */
  attempts: number;
  inputTokens: number;
  outputTokens: number;
  callsWithoutUsage: number;
  msPerCall: { p50: number; p95: number };
  /** Turns that ended with a valid action. */
  acceptedDecisions: number;
  costUsd: number;
  costPerAcceptedDecisionUsd: number | null;
}

export async function runReal(workload: Workload, model: RealModel): Promise<RealResult> {
  const { baseURL, apiKey } = model;
  const requests = countRequests(baseURL);
  try {
    const guard = new SpendingGuard(
      new OpenAICompatAdapter({ baseURL, apiKey, model: model.model, maxRetries: MAX_RETRIES }), model,
    );
    const engine = await createWorld(workload, guard);
    engine.on("tick", () => { if (guard.reached) void engine.stop(); });
    try {
      await measureRun(engine);
    } catch (error) {
      if (!guard.reached) throw error;
    }
    const invalid = engine.getEventLog().filter((event) => event.type === "action:invalid").length;
    const acceptedDecisions = Math.max(0, countDecisions(engine) - invalid);
    return {
      stoppedBy: guard.reached ? "spending limit" : "end",
      modelCalls: guard.latencies.length,
      attempts: requests.count,
      inputTokens: guard.inputTokens,
      outputTokens: guard.outputTokens,
      callsWithoutUsage: guard.callsWithoutUsage,
      msPerCall: { p50: Math.round(percentile(guard.latencies, 50)), p95: Math.round(percentile(guard.latencies, 95)) },
      acceptedDecisions,
      costUsd: rounded(guard.spentUsd, 6),
      costPerAcceptedDecisionUsd: acceptedDecisions > 0 ? rounded(guard.spentUsd / acceptedDecisions, 6) : null,
    };
  } finally {
    requests.restore();
  }
}

function countRequests(baseURL: string): { readonly count: number; restore: () => void } {
  const original = globalThis.fetch;
  const counter = { count: 0, restore: () => { globalThis.fetch = original; } };
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.startsWith(baseURL)) counter.count++;
    return original(input, init);
  };
  return counter;
}

export interface BenchmarkReport {
  profile: Profile;
  /** What the numbers stand for. */
  measures: string;
  version: string;
  date: string;
  hardware: { cpu: string; cores: number; memoryGB: number; os: string; node: string };
  configuration: { repeats: number; model?: string | undefined; limit?: SpendingLimit | undefined };
  runs: { name: string; workload: Workload; results: (RouterResult | MockResult | RealResult)[] }[];
}

const MEASURES: Record<Profile, string> = {
  router: "Finding who hears an utterance and delivering it. No engine, no model.",
  mock: "The engine, on a mock model that answers in 5 ms. Not the speed or the cost of a real model.",
  real: "The whole system on a real model. Most of the time is the model's.",
};

export async function runProfile(
  profile: Profile,
  { repeats = 1, real, runs = variations(profile) }: {
    repeats?: number; real?: RealModel | undefined; runs?: { name: string; workload: Workload }[];
  } = {},
): Promise<BenchmarkReport> {
  if (profile === "real" && !real) throw new Error("The real profile needs a model, its prices and a spending limit.");
  const report: BenchmarkReport = {
    profile,
    measures: MEASURES[profile],
    version: (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version,
    date: new Date().toISOString(),
    hardware: {
      cpu: cpus()[0]?.model ?? "unknown",
      cores: cpus().length,
      memoryGB: Math.round(totalmem() / 1024 ** 3),
      os: `${process.platform} ${process.arch}, ${osVersion()}`,
      node: process.version,
    },
    configuration: {
      repeats,
      ...(real ? {
        model: real.model,
        limit: { maxCostUsd: real.maxCostUsd, inputPriceUsd: real.inputPriceUsd, outputPriceUsd: real.outputPriceUsd },
      } : {}),
    },
    runs: [],
  };
  // One limit for the whole report, not one for each run.
  let leftUsd = real?.maxCostUsd ?? 0;
  for (const { name, workload } of runs) {
    const results: (RouterResult | MockResult | RealResult)[] = [];
    for (let i = 0; i < repeats; i++) {
      if (profile === "router") results.push(await runRouter(workload));
      else if (profile === "mock") results.push(await runMock(workload));
      else {
        const result = await runReal(workload, { ...real!, maxCostUsd: leftUsd });
        leftUsd -= result.costUsd;
        results.push(result);
        if (result.stoppedBy === "spending limit") {
          report.runs.push({ name, workload, results });
          return report;
        }
      }
    }
    report.runs.push({ name, workload, results });
  }
  return report;
}
