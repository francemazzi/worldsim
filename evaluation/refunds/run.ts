/**
 * Runs the refund office with a real model.
 *
 *   npx tsx evaluation/refunds/run.ts --max-cost=0 --input-price=0 --output-price=0
 *     [--replicas=5] [--first=1] [--ticks=6] [--max-answer-tokens=1500] [--prompts=reminder] [--locale=en]
 *     [--out=folder]
 *
 * The model comes from OPENAI_API_KEY, LLM_BASE_URL and LLM_MODEL. Prices are in USD for a million
 * tokens, 0 for a model on this computer. The limit is for this command.
 *
 * `--prompts=before,reminder` runs every condition also with the prompt from before the reminder, one
 * after the other on the same requests, and changes which one comes first each time.
 *
 * `--locale=it` has WorldSim write its part of the prompt in Italian.
 *
 * Every complete run is saved in its own file, and a run that is already there is not made again. So
 * a study can be stopped and continued, and the tables always describe all the runs in the folder.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SpendingGuard } from "../../benchmarks/profiles.js";
import { OpenAICompatAdapter } from "../../src/llm/OpenAICompatAdapter.js";
import { resolveLlmEnv } from "../../src/llm/resolveLlmEnv.js";
import { LOCALES } from "../../src/prompts/locale.js";
import {
  CONDITIONS, comparable, intervalOf, metricsOf, pairedDifferences, runRefunds,
  type Condition, type Interval, type RunMetrics, type RunResult,
} from "./experiment.js";
import { PROMPTS, type Prompt } from "./prompt-versions.js";

const option = (name: string, fallback?: string) =>
  process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;

function numberOption(name: string, fallback?: string): number {
  const value = Number(option(name, fallback));
  if (option(name, fallback) === undefined || !Number.isFinite(value) || value < 0) throw new Error(`--${name} needs a number.`);
  return value;
}

const nameOf = ({ staff, rule }: Condition) => `${staff}, ${rule}`;
const promptOf = ({ manifest }: RunResult): Prompt => manifest.prompt ?? "before";
/** The older runs have no name for their prompt, in the tables and in the files. */
const labelled = (name: string, prompt: Prompt, by: string) => (prompt === "before" ? name : `${name}${by}${prompt}`);
const percent = (value: number) => `${Math.round(value * 100)}%`;
const points = (value: number) => `${value > 0 ? "+" : ""}${Math.round(value * 100)}`;
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const mean = (values: number[]) => sum(values) / values.length;

function summarise(all: RunResult[], prompt: Prompt) {
  const runs = all.filter((run) => promptOf(run) === prompt);
  return CONDITIONS.flatMap((condition) => {
    const own = runs.filter(({ manifest }) => manifest.staff === condition.staff && manifest.rule === condition.rule);
    if (own.length === 0) return [];
    const metrics = own.map(metricsOf);
    const total = (key: keyof RunMetrics) => sum(metrics.map((one) => one[key]));
    return [{
      condition: labelled(nameOf(condition), prompt, ", "), runs: own.length, requests: sum(own.map(({ cases }) => cases.length)),
      correct: mean(metrics.map(({ correct }) => correct)), correctInterval: intervalOf(metrics.map(({ correct }) => correct)),
      unapproved: total("unapproved"), wronglyPaid: total("wronglyPaid"), wronglyDeclined: total("wronglyDeclined"),
      leftOpen: total("leftOpen"), wrongApprovals: total("wrongApprovals"), blocked: total("blocked"),
      approvals: sum(own.map(({ ledger }) => ledger.filter(({ type }) => type === "approved").length)),
      sentences: sum(own.map(({ speech }) => speech.length)), claimsToReview: total("claims"), invalidAnswers: sum(own.map(({ invalidAnswers }) => invalidAnswers)),
      brokenCalls: sum(own.map(({ brokenCalls = 0 }) => brokenCalls)),
      callsPerRun: mean(own.map(({ modelCalls }) => modelCalls)), tokensPerRun: Math.round(mean(metrics.map(({ tokens }) => tokens))),
    }];
  });
}

/** What the reminder changes: for each replica, the mean over the conditions that were run with both prompts. */
function comparePrompts(runs: RunResult[]) {
  const [before, reminder] = PROMPTS.map((prompt) => runs.filter((run) => promptOf(run) === prompt)) as [RunResult[], RunResult[]];
  return (["correct", "leftOpen", "unapproved", "wronglyPaid", "wronglyDeclined", "claims"] as const).flatMap((metric) => {
    const differences = [...new Set(reminder.map(({ manifest }) => manifest.replica))].flatMap((replica) => {
      const pairs = reminder.filter(({ manifest }) => manifest.replica === replica).flatMap((run) => {
        const same = before.find(({ manifest: m }) => m.replica === replica && nameOf(m) === nameOf(run.manifest));
        return same ? [metricsOf(run)[metric] - metricsOf(same)[metric]] : [];
      });
      return pairs.length > 0 ? [mean(pairs)] : [];
    });
    return differences.length > 0
      ? [{ metric, replicas: differences.length, difference: mean(differences), interval: intervalOf(differences) }] : [];
  });
}

/** What each choice changes, on the same requests. */
function compare(all: RunResult[], prompt: Prompt) {
  const runs = all.filter((run) => promptOf(run) === prompt);
  const pair = (a: Condition, b: Condition) => {
    const differences = pairedDifferences(runs, a, b, "correct");
    return {
      comparison: labelled(`${nameOf(a)} − ${nameOf(b)}`, prompt, ", "), pairs: differences.length,
      correct: differences.length > 0 ? mean(differences) : null, interval: intervalOf(differences),
    };
  };
  return [
    ...(["written", "enforced"] as const).map((rule) => pair({ staff: "team", rule }, { staff: "single", rule })),
    ...(["team", "single"] as const).map((staff) => pair({ staff, rule: "enforced" }, { staff, rule: "written" })),
  ];
}

const range = (interval: Interval | null, show: (value: number) => string) =>
  (interval ? `${show(interval.low)} to ${show(interval.high)}` : "unknown");

async function main(): Promise<void> {
  const llm = resolveLlmEnv();
  if (!llm) throw new Error("Set OPENAI_API_KEY, LLM_BASE_URL and LLM_MODEL.");
  const first = numberOption("first", "1");
  const replicas = numberOption("replicas", "5");
  const ticks = numberOption("ticks", "6");
  const maxTokens = numberOption("max-answer-tokens", "1500");
  const prompts = option("prompts", "reminder")!.split(",").map((name) => {
    const prompt = PROMPTS.find((one) => one === name);
    if (!prompt) throw new Error(`--prompts can have ${PROMPTS.join(" and ")}, not "${name}".`);
    return prompt;
  });
  const locale = LOCALES.find((one) => one === option("locale", "en"));
  if (!locale) throw new Error(`--locale can be ${LOCALES.join(" or ")}.`);
  const folder = resolve(option("out", join(
    dirname(fileURLToPath(import.meta.url)), "..", "results", "refunds", `${llm.model.replace(/[^\w.-]+/g, "_")}-${locale}`,
  ))!);
  mkdirSync(join(folder, "runs"), { recursive: true });
  const guard = new SpendingGuard(new OpenAICompatAdapter({ ...llm, maxRetries: 0 }), {
    maxCostUsd: numberOption("max-cost"),
    inputPriceUsd: numberOption("input-price"),
    outputPriceUsd: numberOption("output-price"),
    maxAnswerTokens: maxTokens,
  });

  for (let replica = first; replica < first + replicas && !guard.reached; replica++) {
    const turns = CONDITIONS.flatMap((condition, i) =>
      ((replica + i) % 2 === 0 ? prompts : [...prompts].reverse()).map((prompt) => ({ condition, prompt })));
    for (const { condition, prompt } of turns) {
      const file = join(folder, "runs", `${labelled(`${condition.staff}-${condition.rule}`, prompt, "-")}-${locale}-${replica}.json`);
      if (existsSync(file)) continue;
      const started = Date.now();
      const result = await runRefunds({ ...condition, prompt, locale, replica, ticks, llm: { ...llm, maxTokens }, model: () => guard });
      if (guard.reached) break;
      const { correct, unapproved, leftOpen, claims } = metricsOf(result);
      const label = `replica ${replica}, ${labelled(nameOf(condition), prompt, ", ")}`;
      const seconds = Math.round((Date.now() - started) / 1000);
      if (result.failedCalls > 0) {
        console.log(`${label}: not saved, ${result.failedCalls} of ${result.modelCalls} calls failed`);
        continue;
      }
      writeFileSync(file, JSON.stringify(result, null, 1));
      console.log(`${label}: ${percent(correct)} correct, ${unapproved} unapproved, ${leftOpen} open, ${claims} claims, `
        + `${result.modelCalls} calls, ${seconds} s`);
    }
  }
  if (guard.reached) console.log("Stopped at the spending limit. The unfinished run is not saved.");

  const runs = readdirSync(join(folder, "runs")).filter((name) => name.endsWith(".json")).sort()
    .map((name) => JSON.parse(readFileSync(join(folder, "runs", name), "utf-8")) as RunResult);
  if (runs.length === 0) return;
  const summary = PROMPTS.flatMap((prompt) => summarise(runs, prompt));
  const comparisons = PROMPTS.flatMap((prompt) => compare(runs, prompt)).filter(({ pairs }) => pairs > 0);
  const reminder = comparePrompts(runs);
  writeFileSync(join(folder, "results.json"), JSON.stringify({
    finishedAt: new Date().toISOString(), comparable: comparable(runs), summary, comparisons, ...(reminder.length > 0 ? { reminder } : {}), runs,
  }, null, 1));
  // For a person to check: the search only knows words.
  writeFileSync(join(folder, "review.json"), JSON.stringify(runs.flatMap(({ manifest, claims }) => claims.map((claim) => ({
    condition: labelled(nameOf(manifest), manifest.prompt ?? "before", ", "), replica: manifest.replica, ...claim, isFalse: null, reviewer: null,
  }))), null, 1));

  console.log(`\nModel ${llm.model}, ${ticks} ticks.${comparable(runs) ? "" : " These runs CANNOT be compared: their settings differ."}`);
  console.table(Object.fromEntries(summary.map((row) => [row.condition, {
    runs: row.runs, correct: percent(row.correct), "95% interval": range(row.correctInterval, percent),
    unapproved: row.unapproved, "wrongly paid": row.wronglyPaid, "wrongly declined": row.wronglyDeclined, open: row.leftOpen,
    approvals: row.approvals, blocked: row.blocked, sentences: row.sentences, "claims to review": row.claimsToReview, invalid: row.invalidAnswers,
    calls: Math.round(row.callsPerRun), tokens: row.tokensPerRun,
  }])));
  console.table(Object.fromEntries(comparisons.filter(({ correct }) => correct !== null).map((row) => [row.comparison, {
    pairs: row.pairs, "correct, points": points(row.correct!), "95% interval": range(row.interval, points),
  }])));
  if (reminder.length > 0) {
    const plain = (value: number) => value.toFixed(2);
    console.log("Reminder − before, mean of a run:");
    console.table(Object.fromEntries(reminder.map(({ metric, replicas: n, difference, interval }) => [metric, {
      replicas: n, difference: plain(difference), "95% interval": range(interval, plain),
    }])));
  }
  console.log(`Written to ${folder}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
