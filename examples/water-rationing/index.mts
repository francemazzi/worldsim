/**
 * Water rationing in five ticks: six villagers, one announcement, a readable transcript.
 *
 * With a local model, free and without an account:
 *   OPENAI_API_KEY=ollama LLM_BASE_URL=http://localhost:11434/v1 LLM_MODEL=llama3.1:8b \
 *     npx tsx examples/water-rationing/index.mts
 *
 * With a hosted model:
 *   OPENAI_API_KEY=sk-... npx tsx examples/water-rationing/index.mts
 *
 * Add --studio to follow the run at http://localhost:4400 (and --no-open to keep the browser closed).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  InMemoryGraphStore,
  InMemoryMemoryStore,
  WorldEngine,
  resolveLlmEnv,
  scenarioInterventions,
  studioPlugin,
} from "worldsim";

const here = dirname(fileURLToPath(import.meta.url));
const scenario = JSON.parse(readFileSync(join(here, "scenario.json"), "utf-8"));

const llm = resolveLlmEnv();
if (!llm) {
  console.error("Set OPENAI_API_KEY or OPENROUTER_API_KEY. With Ollama any value works, see the top of this file.");
  process.exit(1);
}

const memoryStore = new InMemoryMemoryStore();
const graphStore = new InMemoryGraphStore();
const world = new WorldEngine({
  worldId: scenario.name,
  maxTicks: scenario.maxTicks,
  tickIntervalMs: scenario.tickIntervalMs,
  llm: { ...llm, maxTokens: 300 },
  rulesPath: { json: scenario.rules.json.map((path: string) => join(here, path)) },
  memoryStore,
  graphStore,
});

const names = new Map<string, string>();
for (const agent of scenario.agents) {
  names.set(agent.id, agent.name);
  world.addAgent(agent);
}
for (const intervention of scenarioInterventions(scenario, (path) => join(here, path))) {
  world.intervene(intervention);
}

world.use({
  name: "transcript",
  version: "1.0.0",
  async onWorldTick(tick) {
    console.log(`\n── tick ${tick} ──`);
  },
  async onInterventionApplied() {
    console.log(`📢 ${scenario.trigger.announcement}`);
  },
  async onAgentAction(action) {
    const content = typeof action.payload === "string"
      ? action.payload
      : (action.payload as { content?: string } | null)?.content;
    const name = names.get(action.agentId) ?? action.agentId;
    if (content && action.actionType === "speak") console.log(`${name}: ${content}`);
    if (content && action.actionType === "interact") console.log(`   (${name}: ${content})`);
    return action;
  },
});

const studio = process.argv.includes("--studio");
if (studio) world.use(studioPlugin({ engine: world, port: 4400, open: !process.argv.includes("--no-open"), memoryStore, graphStore }));

console.log(`${scenario.name}\n${scenario.agents.length} agents, ${scenario.maxTicks} ticks, model ${llm.model}`);
await world.start();

if (studio) {
  console.log("\nStudio stays open at http://localhost:4400. Press Ctrl+C to close it.");
  process.on("SIGINT", () => void world.stop().then(() => process.exit(0)));
}
