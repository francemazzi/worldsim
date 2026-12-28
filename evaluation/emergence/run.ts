/**
 * Runs the balanced emergence study on real models.
 *
 *   npx tsx evaluation/emergence/run.ts --model-a=llama3.1:8b --model-b=qwen2.5:7b --governance=gpt-oss:20b
 *     --max-cost=2 --input-price=0.15 --output-price=0.6 [--replicas=3] [--controls=1] [--ticks=8] [--out=file.json]
 *
 * The provider comes from OPENAI_API_KEY and LLM_BASE_URL, or OPENROUTER_API_KEY. Prices are in USD for a
 * million tokens, those of the most expensive model, or 0 for models on this computer. The limit is for the
 * whole study. The first `--controls` replicas also run without the shock. A run without the shock stops everything. Runs already in the file are kept, so an
 * interrupted study goes on from where it was.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SpendingGuard } from "../../benchmarks/profiles.js";
import { OpenAICompatAdapter } from "../../src/llm/OpenAICompatAdapter.js";
import { resolveLlmEnv } from "../../src/llm/resolveLlmEnv.js";
import { ASSIGNMENTS, comparable, problemsOf, runId, runStudy, type ActionRecord, type ModelInfo, type StudyRun } from "./experiment.js";
import { reportOf } from "./report.js";

const option = (name: string, fallback?: string) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;

function required(name: string): string {
  const value = option(name);
  if (!value) throw new Error(`--${name} is missing.`);
  return value;
}

function numberOption(name: string, fallback?: string): number {
  const value = Number(option(name, fallback));
  if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} needs a number.`);
  return value;
}

/** Ollama tells the digest of the weights. Other servers do not. */
async function describeModel(name: string, baseURL: string): Promise<ModelInfo> {
  try {
    const { models } = await (await fetch(new URL("/api/tags", baseURL))).json() as { models: { name: string; digest: string }[] };
    return { name, revision: models.find((model) => model.name === name)?.digest.slice(0, 16) ?? null };
  } catch {
    return { name, revision: null };
  }
}

async function main(): Promise<void> {
  const llm = resolveLlmEnv();
  if (!llm) throw new Error("Set OPENAI_API_KEY and LLM_BASE_URL, or OPENROUTER_API_KEY.");
  const names = { A: required("model-a"), B: required("model-b"), governance: required("governance") };
  const [A, B, governance] = await Promise.all(Object.values(names).map((name) => describeModel(name, llm.baseURL)));
  const models = { A: A!, B: B!, governance: governance! };
  const replicas = numberOption("replicas", "3");
  const controls = numberOption("controls", "1");
  const ticks = numberOption("ticks", "8");
  const file = resolve(option("out", join(dirname(fileURLToPath(import.meta.url)), "..", "results", "emergence.json"))!);
  mkdirSync(dirname(file), { recursive: true });

  const limit = {
    maxCostUsd: numberOption("max-cost"),
    inputPriceUsd: numberOption("input-price"),
    outputPriceUsd: numberOption("output-price"),
  };
  // One guard for all the models, so the limit is for the study.
  let model = names.A;
  const adapters = Object.fromEntries(Object.values(names).map((name) =>
    [name, new OpenAICompatAdapter({ ...llm, model: name, temperature: 0.3, maxRetries: 0 })]));
  const guard = new SpendingGuard({
    chat: (messages, options) => adapters[model]!.chat(messages, options),
    chatWithTools: (messages, tools, options) => adapters[model]!.chatWithTools(messages, tools, options),
  }, limit);

  const runs: StudyRun[] = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { runs: StudyRun[] }).runs : [];
  for (let replica = 1; replica <= replicas && !guard.reached; replica++) {
    for (const [assignment, control] of ASSIGNMENTS.flatMap((one) => (replica <= controls ? [[one, false], [one, true]] as const : [[one, false]] as const))) {
      if (runs.some(({ manifest }) => manifest.id === runId(assignment, replica, control))) continue;
      const started = Date.now();
      const run = await runStudy({
        assignment, replica, control, ticks, models, llm: { ...llm, temperature: 0.3 },
        // Agents act one at a time, so the model of the last who asked is the right one.
        adapter: (letter) => ({
          chat: (messages, options) => { model = names[letter]; return guard.chat(messages, options); },
          chatWithTools: (messages, tools, options) => { model = names[letter]; return guard.chatWithTools(messages, tools, options); },
        }),
      });
      if (guard.reached) break;
      const problems = problemsOf(run);
      if (problems.length > 0) throw new Error(problems.join("\n"));
      if (!comparable([...runs, run])) throw new Error(`The runs in ${file} have another setup. Use another --out.`);
      runs.push(run);
      const lines = runs.map((one) => JSON.stringify(one)).join(",\n");
      writeFileSync(file, `{"finishedAt": "${new Date().toISOString()}", "costUsd": ${guard.spentUsd}, "runs": [\n${lines}\n]}\n`);
      const count = (is: (action: ActionRecord) => boolean) => run.actions.filter(is).length;
      console.log(`${run.manifest.id}: ${run.actions.length} turns, ${count(({ type }) => type === "speak")} spoken, ${count(({ verdict }) => verdict === "blocked")} blocked, ${run.modelCalls} calls, ${run.invalidAnswers} invalid, ${Math.round((Date.now() - started) / 1000)} s`);
    }
  }
  if (guard.reached) console.log(`Stopped at the spending limit, after ${runs.length} complete runs.`);
  console.log(`\n${reportOf(runs)}\n\nWritten to ${file}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
