/**
 * Runs one benchmark profile, prints a table and writes a JSON file.
 *
 *   npx tsx benchmarks/run.ts router
 *   npx tsx benchmarks/run.ts mock --repeats=3
 *   npx tsx benchmarks/run.ts real --max-cost=0.10 --input-price=0.15 --output-price=0.60
 *
 * The real profile reads OPENAI_API_KEY, LLM_BASE_URL and LLM_MODEL, and starts only with a spending
 * limit and the prices of the model, in USD for a million tokens.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { resolveLlmEnv } from "../src/llm/resolveLlmEnv.js";
import { runProfile, type BenchmarkReport, type Profile, type RealModel } from "./profiles.js";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    repeats: { type: "string", default: "1" },
    out: { type: "string", default: fileURLToPath(new URL("results", import.meta.url)) },
    "max-cost": { type: "string" },
    "input-price": { type: "string" },
    "output-price": { type: "string" },
  },
});

function realModel(): RealModel {
  const llm = resolveLlmEnv();
  if (!llm?.apiKey) throw new Error("Set OPENAI_API_KEY. For a local model any value will do.");
  const [maxCostUsd, inputPriceUsd, outputPriceUsd] = (["max-cost", "input-price", "output-price"] as const).map((name) => {
    const value = Number(values[name] ?? NaN);
    if (!(value >= 0)) throw new Error(`The real profile spends money: set --${name}.`);
    return value;
  });
  return {
    baseURL: llm.baseURL, apiKey: llm.apiKey, model: llm.model,
    maxCostUsd: maxCostUsd!, inputPriceUsd: inputPriceUsd!, outputPriceUsd: outputPriceUsd!,
  };
}

function print(report: BenchmarkReport): void {
  console.log(`\nProfile: ${report.profile}. ${report.measures}`);
  console.log(`worldsim ${report.version} | ${report.hardware.cpu} | Node ${report.hardware.node} | ${report.configuration.repeats} per row\n`);
  console.table(Object.fromEntries(report.runs.flatMap(({ name, results }) => results.map((result, i) => [
    results.length > 1 ? `${name} #${i + 1}` : name,
    Object.fromEntries(Object.entries(result).flatMap(([key, value]) =>
      (typeof value === "object" && value !== null
        ? Object.entries(value).map(([part, number]) => [`${key} ${part}`, number])
        : [[key, value]]))),
  ]))));
}

async function main(): Promise<void> {
  const profile = positionals[0] as Profile;
  if (!["router", "mock", "real"].includes(profile)) {
    console.error("Usage: npx tsx benchmarks/run.ts <router|mock|real> [--repeats=3] [--out=folder]");
    process.exit(1);
  }
  const report = await runProfile(profile, {
    repeats: Number(values.repeats),
    real: profile === "real" ? realModel() : undefined,
  });
  print(report);
  mkdirSync(values.out, { recursive: true });
  const file = join(values.out, `${profile}.json`);
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nWritten to ${file}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
