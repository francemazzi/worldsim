/**
 * WorldSim Evaluation Runner
 *
 * Runs the 3 evaluation scenarios (water-rationing, price-shock, rumor-spread)
 * using WorldEngine + ReportGeneratorPlugin and writes results to evaluation/results/.
 *
 * Usage:
 *   npx tsx evaluation/run-evaluation.ts                  # Run all scenarios
 *   npx tsx evaluation/run-evaluation.ts water-rationing   # Run a single scenario
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileScenarioFile } from "../src/scenario/compileScenario.js";
import { createScenario } from "../src/scenario/createScenario.js";
import type { InteractionConfig, WorldConfig } from "../src/types/WorldTypes.js";
import { resolveLlmEnv } from "../src/llm/resolveLlmEnv.js";

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const SCENARIOS_DIR = resolve(__dirname, "scenarios");
const RESULTS_DIR = resolve(__dirname, "results");

const SCENARIO_NAMES = [
  "water-rationing",
  "price-shock",
  "rumor-spread",
  "village-realistic",
  "enclosure-animals",
  "office-floor",
] as const;
type ScenarioName = (typeof SCENARIO_NAMES)[number];

const PERCEPTION_SCENARIOS = new Set<ScenarioName>([
  "village-realistic",
  "enclosure-animals",
  "office-floor",
]);

// ---------------------------------------------------------------------------
// Run a single scenario
// ---------------------------------------------------------------------------

interface RunOptions {
  /** Override the scenario's `interaction` config. Useful for the legacy/perception comparison runner. */
  interaction?: InteractionConfig | undefined;
  /** Override the output filename. Default: `<scenarioName>.json`. Needed when a path is given. */
  outputName?: string | undefined;
  /** Suppress per-agent printout in the console. Default: false. */
  silent?: boolean | undefined;
  /** Engine settings that replace the scenario's, for instance another model adapter. */
  engine?: Partial<Omit<WorldConfig, "memoryStore" | "graphStore">> | undefined;
  /** Where the report is written. Default: `evaluation/results`. */
  resultsDir?: string | undefined;
}

/** Runs one of the evaluation scenarios, or any scenario given the path of its `.json` file. */
async function runScenario(
  scenarioName: string,
  options: RunOptions = {},
): Promise<void> {
  console.log(`\n${"=".repeat(70)}`);
  console.log(`  SCENARIO: ${scenarioName}`);
  console.log(`${"=".repeat(70)}\n`);

  const plan = compileScenarioFile(
    scenarioName.endsWith(".json") ? scenarioName : join(SCENARIOS_DIR, scenarioName, "scenario.json"),
  );

  console.log(`  Name:    ${plan.name}`);
  console.log(`  Agents:  ${plan.agents.length}`);
  console.log(`  Ticks:   ${plan.maxTicks}`);
  for (const { id, atTick } of plan.interventions) {
    console.log(`  Intervention: ${id} at tick ${atTick}`);
  }
  const interaction = options.interaction ?? plan.interaction;
  if (interaction) {
    console.log(`  Mode:    ${interaction.mode ?? "legacy"}`);
  }
  console.log();

  const llmConfig = options.engine?.llm ?? resolveLlmEnv();
  if (!llmConfig) {
    throw new Error("LLM API key is required (OPENAI_API_KEY or OPENROUTER_API_KEY)");
  }

  const { engine, getReport } = createScenario(plan, llmConfig, {
    engine: { interaction, ...options.engine },
  });

  // Run simulation
  const startTime = Date.now();
  console.log(`  Starting simulation...\n`);

  await engine.start();

  const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);

  // Collect report
  const reportData = getReport();

  if (reportData) {
    // Ensure results directory exists
    const resultsDir = options.resultsDir ?? RESULTS_DIR;
    mkdirSync(resultsDir, { recursive: true });

    const outputName = options.outputName ?? scenarioName;
    const outputPath = join(resultsDir, `${outputName}.json`);
    writeFileSync(outputPath, JSON.stringify(reportData, null, 2), "utf-8");

    console.log(`\n  ${"—".repeat(50)}`);
    console.log(`  RESULTS: ${scenarioName}`);
    console.log(`  ${"—".repeat(50)}`);
    console.log(`  Duration:      ${elapsed}s`);
    console.log(`  Total ticks:   ${reportData.summary.totalTicks}`);
    console.log(`  Total actions: ${reportData.summary.totalActions}`);
    console.log(`  Total events:  ${reportData.summary.totalEvents}`);
    console.log(`  Agents:        ${reportData.summary.agentCount}`);
    if (reportData.metrics.perception) {
      const p = reportData.metrics.perception;
      console.log();
      console.log(`  Perception layer:`);
      console.log(`    Total stimuli:        ${p.totalStimuli}`);
      console.log(`    Topics opened:        ${p.totalTopics}`);
      console.log(`    Links stated:         ${p.links?.explicit} (${p.links?.verified} verified), ${p.links?.inferred} inferred`);
      console.log(`    Reply rate:           ${(p.replyRate * 100).toFixed(1)}%`);
    }
    if (!options.silent) {
      console.log();
      console.log(`  Per-agent actions:`);
      for (const agentReport of reportData.agents) {
        const { name, role, totalActions, actions } = agentReport;
        const perceiveSegment = actions.perceive ? `, perceive: ${actions.perceive}` : "";
        console.log(
          `    ${name} (${role}): ${totalActions} actions — speak: ${actions.speak}, observe: ${actions.observe}, interact: ${actions.interact}, tool: ${actions.tool_call}${perceiveSegment}`,
        );
      }
    }
    console.log();
    console.log(`  Report written to: ${outputPath}`);
  } else {
    console.log(`\n  WARNING: No report generated for ${scenarioName}`);
  }
}

export { runScenario, type RunOptions, SCENARIO_NAMES, PERCEPTION_SCENARIOS };

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  // Check for API key
  if (!resolveLlmEnv()) {
    console.error(
      "Error: An LLM API key is required.\n" +
        "Set OPENAI_API_KEY or OPENROUTER_API_KEY, then run: npx tsx evaluation/run-evaluation.ts",
    );
    process.exit(1);
  }

  // Parse CLI args
  const args = process.argv.slice(2);
  let scenariosToRun: string[];

  if (args.length > 0) {
    const requested = args[0] ?? "";
    if (!SCENARIO_NAMES.includes(requested as ScenarioName)) {
      console.error(
        `Unknown scenario: "${requested}"\nAvailable: ${SCENARIO_NAMES.join(", ")}`,
      );
      process.exit(1);
    }
    scenariosToRun = [requested];
  } else {
    scenariosToRun = [...SCENARIO_NAMES];
  }

  console.log(`\n  WorldSim Evaluation Runner`);
  console.log(`  Model: ${process.env.LLM_MODEL ?? "gpt-4o-mini"}`);
  console.log(`  Scenarios: ${scenariosToRun.join(", ")}`);

  // Run scenarios sequentially
  for (const name of scenariosToRun) {
    await runScenario(name);
  }

  console.log(`\n${"=".repeat(70)}`);
  console.log(`  All evaluations complete.`);
  console.log(`  Results in: ${RESULTS_DIR}`);
  console.log(`${"=".repeat(70)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error("Fatal error:", err);
    process.exit(1);
  });
}
