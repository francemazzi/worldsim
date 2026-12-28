import { WorldEngine, worldRandom, type AgentConfig, type AgentPolicy } from "../src/index.js";
import { InMemoryGraphStore } from "../src/stores/InMemoryGraphStore.js";
import { InMemoryMemoryStore } from "../src/stores/InMemoryMemoryStore.js";
import { measureOfflineRun, percentile } from "./helpers.js";
import { SpeakingModel } from "./profiles.js";

/**
 * Populations where most people follow rules, on a model that answers in 5 ms. It measures the
 * engine. One process for each row, so that the memory of a row is its own:
 *
 *   for n in 500 1000 5000; do npx tsx --expose-gc benchmarks/hybrid.ts $n; done
 *   npx tsx --expose-gc benchmarks/hybrid.ts 500 all-model
 */
const TICKS = 10;
/** Agents for each km², the same in every row: a larger population lives in a larger place. */
const DENSITY = 2000;

const agents = Number(process.argv[2] ?? 500);
const everybodyUsesTheModel = process.argv[3] === "all-model";

/** Answers who speaks to it, chats now and then, and otherwise works. */
const neighbour: AgentPolicy = ({ percepts, tick }) => {
  const heard = percepts.find(({ stimulus }) => stimulus.kind === "speech");
  if (heard && worldRandom() < 0.1) return { actionType: "speak", content: `I heard you, ${heard.stimulus.source.id}` };
  if (worldRandom() < 0.1) return { actionType: "speak", content: `Nice weather on day ${tick}` };
  return { actionType: "interact", content: "works in the field" };
};

/** 1% on the full model, 9% on the light one, 90% on rules. */
function roleOf(i: number): Partial<AgentConfig> {
  if (everybodyUsesTheModel || i % 100 === 0) return { alwaysThink: true };
  if (i % 10 === 0) return { alwaysThink: true, llmTier: "light" };
  // One in a hundred meets something that rules cannot handle.
  return { policy: neighbour, promotion: { when: () => (worldRandom() < 0.01 ? "something unusual" : undefined), ticks: 2 } };
}

async function main(): Promise<void> {
  console.warn = () => {};
  const models = { full: new SpeakingModel(0.5), light: new SpeakingModel(0.5) };
  const engine = new WorldEngine({
    worldId: "hybrid", maxTicks: TICKS, maxConcurrentAgents: 50,
    llm: { baseURL: "http://unused.test", apiKey: "unused", model: "full" },
    lightLlm: { baseURL: "http://unused.test", apiKey: "unused", model: "light" },
    adapterFactory: ({ model }) => models[model as keyof typeof models],
    interaction: { mode: "perception", defaultSenses: [{ channel: "sound", radiusKm: 0.05 }, { channel: "language" }] },
    memoryStore: new InMemoryMemoryStore(), graphStore: new InMemoryGraphStore(),
    promotions: { maxAtOnce: Math.max(1, agents / 100) },
  });
  const side = Math.sqrt(agents / DENSITY);
  let state = 7;
  const random = (): number => (state = (state * 48271) % 2147483647) / 2147483647;
  for (let i = 0; i < agents; i++) {
    const current = { latitude: 45 + (random() * side) / 111, longitude: 9 + (random() * side) / 78 };
    engine.addAgent({
      id: `agent-${i}`, role: "person", name: `Agent ${i}`,
      profile: { name: `Agent ${i}`, personality: ["curious"], goals: ["a good harvest"], location: { current } },
      ...roleOf(i),
    });
  }
  let promotions = 0;
  let failures = 0;
  engine.on("event", ({ type }) => {
    if (type === "agent:promoted") promotions++;
    if (type === "agent:error") failures++;
  });
  let peak = 0;
  engine.on("tick", () => { peak = Math.max(peak, process.memoryUsage().heapUsed); });
  const { tickTimesMs } = await measureOfflineRun(engine);
  if (failures > 0) throw new Error(`${failures} turns failed`);
  globalThis.gc?.();
  const megabytes = (bytes: number): number => Math.round(bytes / 1024 / 1024);
  console.log(JSON.stringify({
    agents, population: everybodyUsesTheModel ? "all on the full model" : "hybrid", ticks: TICKS,
    fullCallsPerTick: models.full.callCount / TICKS, lightCallsPerTick: models.light.callCount / TICKS, promotions,
    msPerTick: { p50: Math.round(percentile(tickTimesMs, 50)), p95: Math.round(percentile(tickTimesMs, 95)) },
    peakHeapMB: megabytes(peak), heapAtEndMB: megabytes(process.memoryUsage().heapUsed),
  }));
}

void main();
