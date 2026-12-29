/**
 * Villaggio del Sole — Community Policy Simulation Demo
 *
 * A small Italian village faces a new water rationing policy.
 * Watch how nine agents with distinct personalities react, form coalitions,
 * comply or resist.
 *
 * The same as `npx worldsim demo village`. Add `--live-data` for the current weather.
 *
 * Usage:
 *   OPENAI_API_KEY=sk-... npx tsx examples/community-demo/index.mts
 *   OPENROUTER_API_KEY=sk-or-v1-... LLM_MODEL=anthropic/claude-3.5-sonnet npx tsx examples/community-demo/index.mts
 *   # Then open http://localhost:4400
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveLlmEnv, runScenarioFile } from "worldsim";

const llm = resolveLlmEnv();
if (!llm) {
  console.error("Error: An LLM API key is required.");
  console.error("Set OPENAI_API_KEY or OPENROUTER_API_KEY.");
  console.error("Usage: OPENAI_API_KEY=sk-... npx tsx examples/community-demo/index.mts");
  process.exit(1);
}

const { engine } = await runScenarioFile(join(dirname(fileURLToPath(import.meta.url)), "scenario.json"), {
  llm,
  liveData: process.argv.includes("--live-data"),
  studio: { host: "127.0.0.1", port: 4400, token: undefined, open: true },
});

// Studio keeps the process alive.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await engine.stop();
    process.exit(0);
  });
}
