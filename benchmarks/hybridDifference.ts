import { WorldEngine, worldRandom, type AgentConfig, type AgentPolicy } from "../src/index.js";
import { InMemoryGraphStore } from "../src/stores/InMemoryGraphStore.js";
import { InMemoryMemoryStore } from "../src/stores/InMemoryMemoryStore.js";

/**
 * The same eight neighbours twice, all on a real model and then six of them on rules, to see how
 * much the outcome changes. It reads LLM_BASE_URL, LLM_MODEL and OPENAI_API_KEY and has no spending
 * limit, so use a local model:
 *
 *   LLM_BASE_URL=http://localhost:11434/v1 LLM_MODEL=llama3.1:8b OPENAI_API_KEY=unused npx tsx benchmarks/hybridDifference.ts
 */
const AGENTS = 8;
const IDS = Array.from({ length: AGENTS }, (_, i) => `n${i}`);
const TICKS = 5;
const REPLICAS = 3;

const neighbour: AgentPolicy = ({ percepts }) => {
  const heard = percepts.find(({ stimulus }) => stimulus.kind === "speech");
  if (heard && worldRandom() < 0.5) return { actionType: "speak", content: `I agree with ${heard.stimulus.source.id}` };
  if (worldRandom() < 0.2) return { actionType: "speak", content: "Will it rain before the harvest?" };
  return { actionType: "interact", content: "works in the field" };
};

async function run(hybrid: boolean, seed: string) {
  const { LLM_BASE_URL: baseURL, LLM_MODEL: model, OPENAI_API_KEY: apiKey } = process.env;
  if (!baseURL || !model || !apiKey) throw new Error("Set LLM_BASE_URL, LLM_MODEL and OPENAI_API_KEY.");
  const graphStore = new InMemoryGraphStore();
  const engine = new WorldEngine({
    worldId: "neighbours", seed, maxTicks: TICKS, tickIntervalMs: 0, maxConcurrentAgents: 2,
    llm: { baseURL, model, apiKey, maxTokens: 300 },
    memoryStore: new InMemoryMemoryStore(), graphStore,
    interaction: { mode: "perception", defaultSenses: [{ channel: "sound", radiusKm: 0.05 }, { channel: "language" }] },
  });
  for (const [i, id] of IDS.entries()) {
    const rules: Partial<AgentConfig> = hybrid && i >= 2 ? { policy: neighbour } : {};
    engine.addAgent({
      id, role: "person", name: `Neighbour ${i}`, alwaysThink: true,
      profile: {
        name: `Neighbour ${i}`, profession: "farmer", personality: ["practical"], goals: ["a good harvest"],
        location: { current: { latitude: 45, longitude: 9 } },
      },
      ...rules,
    });
  }
  const actions: Record<string, number> = {};
  let spokenByTheTwo = 0;
  engine.on("event", ({ type, agentId, payload }) => {
    if (type !== "action:executed") return;
    const { actionType } = payload as { actionType: string };
    actions[actionType] = (actions[actionType] ?? 0) + 1;
    if (actionType === "speak" && (agentId === "n0" || agentId === "n1")) spokenByTheTwo++;
  });
  await engine.start();
  const ties = (await Promise.all(IDS.map((agentId) => graphStore.getRelationships({ agentId })))).flat()
    .filter(({ type }) => type === "knows");
  const total = Object.values(actions).reduce((sum, count) => sum + count, 0);
  return {
    population: hybrid ? "2 on the model, 6 on rules" : "all on the model",
    modelCalls: IDS.reduce((sum, id) => sum + (engine.getTokenUsage(id)?.lifetimeRequests ?? 0), 0),
    speechShare: Number(((actions["speak"] ?? 0) / total).toFixed(2)),
    speechOfTheTwoOnTheModel: spokenByTheTwo,
    meanFamiliarity: Number((ties.reduce((sum, { strength }) => sum + strength, 0) / Math.max(1, ties.length)).toFixed(2)),
    actions,
  };
}

async function main(): Promise<void> {
  for (let i = 1; i <= REPLICAS; i++) {
    for (const hybrid of [false, true]) console.log(JSON.stringify({ seed: `r${i}`, ...await run(hybrid, `r${i}`) }));
  }
}

void main();
