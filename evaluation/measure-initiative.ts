/**
 * Measures what `initiativeInterval` changes on the evaluation scenarios: how many turns ask the
 * model, and how much the agents still say.
 *
 * Usage, with a model on this computer (Ollama):
 *   npx tsx evaluation/measure-initiative.ts [--scenarios=a,b] [--intervals=1,3,5,10] [--ticks=12] [--runs=1] [--out=file.json]
 *   OLLAMA_MODEL selects the model. Default: llama3.1:8b.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OpenAICompatAdapter } from "../src/llm/OpenAICompatAdapter.js";
import { loadScenario } from "../src/scenario/createScenario.js";
import type { ScenarioConfig } from "../src/types/ScenarioTypes.js";

const SCENARIOS = ["village-realistic", "enclosure-animals", "office-floor", "water-rationing", "price-shock", "rumor-spread"];
const scenariosDir = resolve(dirname(fileURLToPath(import.meta.url)), "scenarios");
const model = process.env.OLLAMA_MODEL ?? "llama3.1:8b";
const option = (name: string, fallback: string) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.split("=")[1] ?? fallback;
const scenarios = option("scenarios", SCENARIOS.join(",")).split(",");
const intervals = option("intervals", "1,3,5,10").split(",").map(Number);
const ticks = Number(option("ticks", "12"));
const runs = Number(option("runs", "1"));
const out = resolve(option("out", "evaluation/results/initiative.json"));

interface Row {
  scenario: string;
  interval: number;
  run: number;
  /** Turns the agents had: one for each active agent and tick. */
  turns: number;
  /** Turns in which an agent asked the model. */
  askedTurns: number;
  modelCalls: number;
  spoken: number;
  /** Agents that spoke at least once, of `agents`. */
  speakers: number;
  agents: number;
  /** The most consecutive ticks without a word from anyone. */
  longestSilence: number;
  /** Utterances identical to an earlier one of the same agent. */
  repeated: number;
  seconds: number;
}

async function measure(name: string, interval: number, run: number): Promise<Row> {
  const baseDir = join(scenariosDir, name);
  const scenario = JSON.parse(readFileSync(join(baseDir, "scenario.json"), "utf8")) as ScenarioConfig;
  const persons = scenario.agents.filter((agent) => agent.role === "person");
  for (const agent of persons) agent.initiativeInterval = interval;
  scenario.maxTicks = ticks;
  scenario.tickIntervalMs = 0;
  // Everything that happens to the world must happen within the shorter run.
  if (scenario.trigger) scenario.trigger.atTick = Math.min(scenario.trigger.atTick ?? 1, Math.ceil(ticks / 2));
  for (const event of scenario.interventions ?? []) event.atTick = Math.min(event.atTick ?? 1, Math.ceil(ticks / 2));

  let modelCalls = 0;
  const { engine } = loadScenario(scenario, { baseURL: "http://localhost:11434/v1", apiKey: "local", model, maxTokens: 300 }, {
    baseDir,
    adapterFactory: (config) => {
      const adapter = new OpenAICompatAdapter(config);
      return {
        chat: (messages, options) => (modelCalls++, adapter.chat(messages, options)),
        chatWithTools: (messages, tools, options) => (modelCalls++, adapter.chatWithTools(messages, tools, options)),
      };
    },
  });
  const turns = new Set<string>();
  const quiet = new Set<string>();
  const spoken: { tick: number; agent: string; text: string }[] = [];
  engine.use({
    name: "measure", version: "1.0.0",
    onAgentAction: async (action) => {
      const turn = `${action.agentId}@${action.tick}`;
      const payload = action.payload as { status?: string; content?: string } | undefined;
      turns.add(turn);
      if (payload?.status === "quiet" || payload?.status === "resting") quiet.add(turn);
      if (action.actionType === "speak") spoken.push({ tick: action.tick, agent: action.agentId, text: String(payload?.content) });
      return action;
    },
  });
  const started = Date.now();
  await engine.start();

  const tickOfSpeech = [0, ...new Set(spoken.map((s) => s.tick)), ticks + 1].sort((a, b) => a - b);
  return {
    scenario: name, interval, run, modelCalls,
    turns: turns.size,
    askedTurns: turns.size - quiet.size,
    spoken: spoken.length,
    speakers: new Set(spoken.map((s) => s.agent)).size,
    agents: persons.length,
    longestSilence: Math.max(...tickOfSpeech.slice(1).map((tick, i) => tick - tickOfSpeech[i]! - 1)),
    repeated: spoken.length - new Set(spoken.map((s) => `${s.agent}:${s.text}`)).size,
    seconds: Math.round((Date.now() - started) / 1000),
  };
}

const report = console.error.bind(console);
console.log = console.info = console.warn = () => {};
const rows: Row[] = [];

async function main(): Promise<void> {
  for (let run = 1; run <= runs; run++) {
    for (const name of scenarios) {
      for (const interval of intervals) {
        const row = await measure(name, interval, run);
        rows.push(row);
        if (existsSync(dirname(out))) writeFileSync(out, JSON.stringify({ model, ticks, rows }, null, 1));
        report(JSON.stringify(row));
      }
    }
  }
}

void main();
