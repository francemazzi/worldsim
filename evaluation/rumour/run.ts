/**
 * Runs the rumour experiment with a real model.
 *
 *   npx tsx evaluation/rumour/run.ts --max-cost=2 --input-price=0.15 --output-price=0.6
 *     [--replicas=3] [--controls=1] [--ticks=10] [--conditions=broadcast,proximity] [--at-once=1] [--out=folder]
 *
 * The model comes from OPENAI_API_KEY, LLM_BASE_URL and LLM_MODEL. Prices are in USD for a million
 * tokens, 0 for a model on this computer. The limit is for the whole study: the runs that would go
 * over it are not in the results. The first `--controls` replicas also run without the rumour.
 * `--at-once` runs go on side by side, each with one person at a time as always. Runs already in the folder
 * are kept, so an interrupted study goes on from where it was, and so are the judgements in review.json.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SpendingGuard } from "../../benchmarks/profiles.js";
import { OpenAICompatAdapter } from "../../src/llm/OpenAICompatAdapter.js";
import { resolveLlmEnv } from "../../src/llm/resolveLlmEnv.js";
import {
  CONDITIONS, RUMOUR_TICK, comparable, metricsOf, replicasFor, runRumour, spreadOf, type Condition, type Retelling,
  type RunResult,
} from "./experiment.js";

const option = (name: string, fallback?: string) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;

function numberOption(name: string, fallback?: string): number {
  const value = Number(option(name, fallback));
  if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} needs a number.`);
  return value;
}

interface Results { costUsd: number; runs: RunResult[]; controlRuns: RunResult[] }

/** A sentence for a person to judge. The sample is the first one of each person in each run. */
interface Review extends Retelling {
  condition: Condition;
  replica: number;
  expected: string;
  sample: boolean;
  sameMeaning: boolean | null;
  reviewer: string | null;
  note: string | null;
}

function readJson<T>(file: string, fallback: T): T {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as T : fallback;
}

const percent = (value: number) => `${Math.round(value * 100)}%`;

function summarise(condition: Condition, runs: RunResult[]) {
  const metrics = runs.map(metricsOf);
  const reached = spreadOf(metrics.map((m) => m.reached));
  const present = (values: (number | null)[]) => values.filter((value) => value !== null);
  const half = present(metrics.map((m) => m.ticksToHalf));
  const calls = runs.reduce((sum, run) => sum + run.modelCalls, 0);
  return {
    condition,
    runs: runs.length,
    toldIn: `${metrics.filter(({ told }) => told).length} of ${runs.length} runs`,
    reached,
    reachedWhenTold: spreadOf(metrics.filter(({ told }) => told).map((m) => m.reached)),
    reachedByDetail: spreadOf(metrics.map((m) => m.reachedByDetail)),
    notReached: reached && 1 - reached.mean,
    halfReachedIn: `${half.length} of ${runs.length} runs`,
    ticksToHalf: spreadOf(half),
    distorted: spreadOf(present(metrics.map((m) => m.distorted))),
    tokensPerPersonReached: spreadOf(present(metrics.map((m) => m.tokensPerPersonReached))),
    invalidAnswers: calls === 0 ? null : runs.reduce((sum, run) => sum + run.invalidAnswers, 0) / calls,
    unexplained: runs.reduce((sum, run) => sum + run.unexplained.length, 0),
    replicasForTenPoints: reached?.deviation == null ? null : replicasFor(reached.deviation, 0.1),
  };
}

async function main(): Promise<void> {
  const llm = resolveLlmEnv();
  if (!llm) throw new Error("Set OPENAI_API_KEY, LLM_BASE_URL and LLM_MODEL.");
  const replicas = numberOption("replicas", "3");
  const controlReplicas = numberOption("controls", "1");
  const ticks = numberOption("ticks", "10");
  const conditions = option("conditions", CONDITIONS.join(","))!.split(",") as Condition[];
  const unknown = conditions.filter((condition) => !CONDITIONS.includes(condition));
  if (unknown.length > 0) throw new Error(`Unknown conditions: ${unknown.join(", ")}`);
  const folder = resolve(option("out", join(dirname(fileURLToPath(import.meta.url)), "..", "results", "rumour"))!);
  mkdirSync(folder, { recursive: true });

  const { costUsd: spentBefore, runs, controlRuns: controls } =
    readJson<Results>(join(folder, "results.json"), { costUsd: 0, runs: [], controlRuns: [] });
  const other = [...runs, ...controls].find(({ manifest }) => manifest.model !== llm.model || manifest.ticks !== ticks);
  if (other) {
    throw new Error(`${folder} has runs of ${other.manifest.model} with ${other.manifest.ticks} ticks. Use another --out.`);
  }
  const reviewed = readJson<Review[]>(join(folder, "review.json"), []);

  const guard = new SpendingGuard(new OpenAICompatAdapter({ ...llm, maxRetries: 0 }), {
    maxCostUsd: numberOption("max-cost") - spentBefore,
    inputPriceUsd: numberOption("input-price"),
    outputPriceUsd: numberOption("output-price"),
  });
  const save = () => {
    const all = [...runs, ...controls];
    const summary = conditions.map((condition) => summarise(condition, runs.filter(({ manifest }) => manifest.condition === condition)));
    const controlExposures = controls.reduce((sum, run) => sum + run.people.filter(({ exposure }) => exposure).length, 0);
    writeFileSync(join(folder, "results.json"), JSON.stringify({
      finishedAt: new Date().toISOString(),
      comparable: comparable(all.map(({ manifest }) => manifest)),
      costUsd: spentBefore + guard.spentUsd,
      controls: { runs: controls.length, exposures: controlExposures },
      summary, runs, controlRuns: controls,
    }, null, 1));
    // For a person to read: the automatic check only knows whether the number is still there.
    writeFileSync(join(folder, "review.json"), JSON.stringify(runs.flatMap(({ manifest, detail, retellings }) =>
      retellings.map((retelling, i): Review => {
        const { condition, replica } = manifest;
        const { sameMeaning = null, reviewer = null, note = null } = reviewed.find((sentence) =>
          sentence.condition === condition && sentence.replica === replica && sentence.tick === retelling.tick
          && sentence.agentId === retelling.agentId && sentence.text === retelling.text) ?? {};
        const sample = retellings.findIndex(({ agentId }) => agentId === retelling.agentId) === i;
        return { condition, replica, expected: detail, ...retelling, sample, sameMeaning, reviewer, note };
      })), null, 1));
    return { summary, controlExposures };
  };

  const todo = Array.from({ length: replicas }, (_, i) => i + 1).flatMap((replica) =>
    conditions.flatMap((condition) => (replica <= controlReplicas ? [false, true] : [false])
      .map((control) => ({ condition, replica, control }))))
    .filter((job) => ![...runs, ...controls].some(({ manifest }) =>
      manifest.condition === job.condition && manifest.replica === job.replica && manifest.control === job.control));

  await Promise.all(Array.from({ length: Math.max(1, numberOption("at-once", "1")) }, async () => {
    for (let job = todo.shift(); job && !guard.reached; job = todo.shift()) {
      const { condition, replica, control } = job;
      const started = Date.now();
      const result = await runRumour({ ...job, ticks, llm, model: () => guard });
      if (guard.reached) return;
      (control ? controls : runs).push(result);
      save();
      const { reached } = metricsOf(result);
      console.log(`replica ${replica}, ${condition}${control ? ", no rumour" : ""}: ${control
        ? `${result.people.filter(({ exposure }) => exposure).length} exposures`
        : `${percent(reached)} reached`}, ${result.modelCalls} calls, ${Math.round((Date.now() - started) / 1000)} s`);
    }
  }));

  const { summary, controlExposures } = save();
  if (guard.reached) console.log(`Stopped at the spending limit, after ${runs.length + controls.length} complete runs.`);
  console.log(`\nModel ${llm.model}, ${ticks} ticks, rumour at tick ${RUMOUR_TICK}. Without the rumour: ${controls.length} runs, ${controlExposures} exposures.`);
  console.table(Object.fromEntries(summary.map((row) => [row.condition, {
    runs: row.runs,
    told: row.toldIn,
    reached: row.reached ? `${percent(row.reached.mean)} (${percent(row.reached.min)}–${percent(row.reached.max)})` : "-",
    "with the number": row.reachedByDetail ? percent(row.reachedByDetail.mean) : "-",
    "half reached": row.halfReachedIn,
    "ticks to half": row.ticksToHalf?.mean ?? "not reached",
    distorted: row.distorted ? percent(row.distorted.mean) : "-",
    "invalid answers": row.invalidAnswers === null ? "-" : percent(row.invalidAnswers),
    "tokens per person": row.tokensPerPersonReached ? Math.round(row.tokensPerPersonReached.mean) : "-",
    unexplained: row.unexplained,
    "replicas for ±10 points": row.replicasForTenPoints ?? "unknown",
  }])));
  console.log(`Written to ${folder}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
