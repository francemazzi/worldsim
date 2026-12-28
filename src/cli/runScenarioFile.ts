import type { WorldEngine } from "../engine/WorldEngine.js";
import { compileScenarioFile } from "../scenario/compileScenario.js";
import { createScenario, type CreateScenarioOptions, type ScenarioResult } from "../scenario/createScenario.js";
import { studioPlugin } from "../studio/StudioPlugin.js";
import { dashboardUrl } from "../studio/openBrowser.js";
import type { PolicyShockAnalysis, SimulationReport } from "../types/ReportTypes.js";
import type { LLMConfig } from "../types/WorldTypes.js";

export interface RunScenarioFileOptions extends CreateScenarioOptions {
  llm: LLMConfig;
  /** Leave it out to run without a dashboard. */
  studio?: { host: string; port: number; token: string | undefined; open: boolean } | undefined;
}

/** What `worldsim demo` and `worldsim run` do. */
export async function runScenarioFile(path: string, options: RunScenarioFileOptions): Promise<ScenarioResult> {
  const { llm, studio, ...rest } = options;
  const plan = compileScenarioFile(path);
  const result = createScenario(plan, llm, rest);

  console.log(`\n  ${plan.name}`);
  console.log(`  ${plan.agents.length} agents | ${plan.maxTicks} ticks | ${plan.interventions.length} interventions`);
  console.log(`  Model: ${llm.model}`);
  let over: Promise<void> | undefined;
  if (studio) {
    const dashboard = studioPlugin({
      engine: result.engine,
      ...studio,
      memoryStore: result.memoryStore,
      graphStore: result.graphStore,
      reportGetter: () => result.getReport(),
    });
    over = new Promise((resolve) => {
      result.engine.use({ ...dashboard, onWorldStop: async (context, events) => {
        await dashboard.onWorldStop?.(context, events);
        resolve();
      } });
    });
    console.log(`  Studio dashboard: ${dashboardUrl(studio.host, studio.port)}\n`);
  }

  await untilOver(result.engine, over);
  const report = result.getReport();
  if (report) console.log(summary(report));
  return result;
}

/** `start()` also resolves when someone pauses the world from Studio. */
async function untilOver(engine: WorldEngine, over: Promise<void> | undefined): Promise<void> {
  let failure: string | undefined;
  engine.on("event", ({ type, payload }) => {
    if (type === "world:failed") failure = (payload as { error: string }).error;
  });
  await engine.start();
  if (engine.getStatus() !== "paused") return;
  await over;
  await engine.stop(); // Waits for the rest of the closing.
  if (failure !== undefined) throw new Error(failure);
}

function summary(report: SimulationReport): string {
  const seconds = (report.summary.durationMs / 1000).toFixed(1);
  const lines = ["", `  Simulation complete: ${report.summary.totalActions} actions in ${seconds}s`];
  if (report.shock) lines.push("", ...beforeAndAfter(report.shock));
  return lines.join("\n");
}

function beforeAndAfter({ triggerTick, windowTicks, description, pre, post }: PolicyShockAnalysis): string[] {
  const row = (label: string, before: string, after: string): string =>
    `  ${label.padEnd(28)}${before.padEnd(12)}${after}`;
  return [
    `  Tick ${triggerTick}: ${description ?? "the world changed"}`,
    "",
    row(`Up to ${windowTicks} ticks each side`, "before", "after"),
    row("Mood", pre?.avgMood ?? "-", post.avgMood),
    row("Energy", pre?.avgEnergy.toFixed(1) ?? "-", post.avgEnergy.toFixed(1)),
    row("Messages per agent and tick", pre?.speakRate.toFixed(2) ?? "-", post.speakRate.toFixed(2)),
    row("Tools per agent and tick", pre?.toolCallRate.toFixed(2) ?? "-", post.toolCallRate.toFixed(2)),
  ];
}
