import { parseArgs } from "node:util";
import { readFileSync, existsSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { StudioServer } from "../studio/StudioServer.js";
import { OFFICE, runOfflineDemo, VILLAGE, type OfflineScript } from "./offlineDemo.js";
import { runScenarioFile } from "./runScenarioFile.js";
import { ServerAccessError } from "../security/ServerAccess.js";
import { dashboardUrl, openBrowser } from "../studio/openBrowser.js";
import { resolveLlmEnv } from "../llm/resolveLlmEnv.js";

/** The demos, the default one first. `live` is the example that runs with a real model. */
const DEMOS: Record<string, { live: string; offline: OfflineScript }> = {
  office: { live: "office-launch", offline: OFFICE },
  village: { live: "community-demo", offline: VILLAGE },
};

const HELP = `
WorldSim CLI

Commands:
  studio    Launch the WorldSim Studio dashboard (live + multi-world ready)
  demo      Run a built-in demo with Studio: office (default) or village
  run       Run a scenario file with Studio

Options:
  --port, -p <number>     Port for the Studio server (default: 4400)
  --host <address>        Address to listen on (default: 127.0.0.1, this machine only).
                          Any other address requires WORLDSIM_STUDIO_TOKEN
  --config, -c <path>     Path to worldsim.studio.json config file
  --model, -m <string>    LLM model name (default: gpt-4o-mini)
  --base-url <string>     LLM base URL (default: https://api.openai.com/v1)
  --no-open               Don't auto-open browser
  --headless              No Studio: print the summary and exit (demo, run)
  --offline               Scripted replies: no key, no network (demo)
  --record <folder>       Write a journal of the run there, with prompts and
                          answers (not with --offline)
  --diagnostics           Show private messages in "Why did they act?" also with a token (studio)
  --live-data             Current weather instead of the recorded one (demo village, run)
  --help, -h              Show this help message

Usage:
  npx worldsim demo --offline                    # See who hears the news, without a model
  npx worldsim demo                              # An office where the launch date changes
  npx worldsim demo village                      # An Italian village where water is rationed
  npx worldsim demo --model gpt-4o              # Use a specific model
  npx worldsim run my-scenario/scenario.json     # Run your own scenario
  npx worldsim studio                            # Dashboard live + run history
  npx worldsim studio --port 5000

Environment:
  WORLDSIM_STUDIO_TOKEN    Token that Studio asks for, at least 16 characters
  OPENAI_API_KEY           OpenAI API key (demo command)
  OPENROUTER_API_KEY       OpenRouter API key (alternative to OpenAI)
  LLM_BASE_URL             Override LLM endpoint
  LLM_MODEL                Override model name
  OPENROUTER_HTTP_REFERER  Optional OpenRouter HTTP-Referer header
  OPENROUTER_APP_NAME      Optional OpenRouter X-Title header
`.trim();

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    options: {
      port: { type: "string", short: "p" },
      host: { type: "string" },
      config: { type: "string", short: "c" },
      model: { type: "string", short: "m" },
      "base-url": { type: "string" },
      open: { type: "boolean", default: true },
      "no-open": { type: "boolean", default: false },
      headless: { type: "boolean", default: false },
      offline: { type: "boolean", default: false },
      "live-data": { type: "boolean", default: false },
      record: { type: "string" },
      diagnostics: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
    strict: false,
  });

  if (values.help || positionals.length === 0) {
    console.log(HELP);
    process.exit(0);
  }

  const command = positionals[0];

  if (command === "demo") {
    await runDemo(positionals[1] ?? "office", values);
  } else if (command === "run") {
    await runScenario(positionals[1], values);
  } else if (command === "studio") {
    await runStudio(values);
  } else {
    console.error(`Unknown command: ${command}`);
    console.log(HELP);
    process.exit(1);
  }
}

async function runDemo(name: string, values: Record<string, unknown>): Promise<void> {
  const demo = Object.hasOwn(DEMOS, name) ? DEMOS[name] : undefined;
  if (!demo) {
    console.error(`Error: There is no demo "${name}". Choose one of: ${Object.keys(DEMOS).join(", ")}`);
    process.exit(1);
  }
  if (values.offline) {
    const scenario = findExample(demo.offline.scenario);
    await runOfflineDemo(scenario, demo.offline);
    console.log(`  The same people with a real model:\n  OPENAI_API_KEY=... npx worldsim run "${scenario}"\n`);
    return;
  }
  await runScenario(findExample(demo.live), values);
}

/** The scenario file of an example that ships with the package. */
function findExample(name: string): string {
  let currentDir: string;
  try {
    currentDir = typeof __dirname !== "undefined" ? __dirname : dirname(fileURLToPath(import.meta.url));
  } catch {
    currentDir = process.cwd();
  }

  // Try multiple paths for the scenario (dev vs npm install)
  const scenarioPaths = [
    join(currentDir, "..", "..", "examples", name, "scenario.json"),
    join(currentDir, "..", "examples", name, "scenario.json"),
    join(process.cwd(), "examples", name, "scenario.json"),
  ];
  const scenarioPath = scenarioPaths.find((path) => existsSync(path));
  if (!scenarioPath) {
    console.error(`Error: Could not find the ${name} scenario.`);
    console.error("Searched:", scenarioPaths.join(", "));
    process.exit(1);
  }
  return scenarioPath;
}

async function runScenario(path: string | undefined, values: Record<string, unknown>): Promise<void> {
  if (!path) {
    console.error("Error: Which scenario? For example: npx worldsim run my-scenario/scenario.json");
    process.exit(1);
  }
  const model = (values.model as string) ?? process.env.LLM_MODEL;
  const baseURL = (values["base-url"] as string) ?? process.env.LLM_BASE_URL;
  const llm = resolveLlmEnv({
    ...(model ? { model } : {}),
    ...(baseURL ? { baseURL } : {}),
  });
  if (!llm) {
    console.error("Error: An LLM API key is required.");
    console.error("Set OPENAI_API_KEY or OPENROUTER_API_KEY and run the command again.");
    process.exit(1);
  }

  const { engine } = await runScenarioFile(path, {
    llm,
    liveData: Boolean(values["live-data"]),
    engine: typeof values.record === "string" ? { journal: { directory: values.record } } : {},
    studio: values.headless ? undefined : {
      port: values.port ? parseInt(values.port as string, 10) : 4400,
      host: (values.host as string | undefined) ?? "127.0.0.1",
      token: studioToken(),
      open: !values["no-open"],
    },
  });

  if (values.headless) return;
  // Keep alive for Studio
  setupShutdown(async () => {
    await engine.stop();
  });
}

async function runStudio(values: Record<string, unknown>): Promise<void> {
  let config: Record<string, unknown> = {};
  const configPath = (values.config as string) ?? findConfig();
  if (configPath && existsSync(configPath)) {
    try {
      config = JSON.parse(readFileSync(resolve(configPath), "utf-8"));
      console.log(`[WorldSim Studio] Loaded config from ${configPath}`);
    } catch (err) {
      console.error(`Failed to parse config: ${(err as Error).message}`);
      process.exit(1);
    }
  }

  const port = values.port
    ? parseInt(values.port as string, 10)
    : (config.port as number) ?? 4400;
  const host = (values.host as string | undefined) ?? (config.host as string | undefined) ?? "127.0.0.1";

  const shouldOpen = !values["no-open"];

  const multiWorldEnabled = process.env.STUDIO_MULTI_WORLD !== "false";
  console.log(`[WorldSim Studio] Starting in live mode (${multiWorldEnabled ? "multi-world enabled" : "single-world compatibility"})...`);

  const server = new StudioServer({
    port, host, token: studioToken(),
    record: typeof values.record === "string" ? values.record : undefined,
    diagnostics: values.diagnostics === true ? true : undefined,
  });

  await server.start();
  const url = dashboardUrl(host, port);
  console.log(`[WorldSim Studio] Dashboard ready at ${url}`);

  if (shouldOpen) {
    openBrowser(url);
  }

  setupShutdown(async () => {
    await server.close();
  });
}

/** Read from the environment only: command-line arguments are visible to other users. */
function studioToken(): string | undefined {
  return process.env.WORLDSIM_STUDIO_TOKEN || undefined;
}

function setupShutdown(cleanup: () => Promise<void>): void {
  process.on("SIGINT", async () => {
    console.log("\nShutting down...");
    await cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", async () => {
    await cleanup();
    process.exit(0);
  });
}

function findConfig(): string | null {
  const candidates = ["worldsim.studio.json", ".worldsim-studio.json"];
  for (const candidate of candidates) {
    if (existsSync(resolve(candidate))) return resolve(candidate);
  }
  return null;
}

main().catch((err) => {
  if (err instanceof ServerAccessError) {
    console.error(`${err.message}\nThe command line reads the token from WORLDSIM_STUDIO_TOKEN.`);
    process.exit(1);
  }
  console.error("Fatal error:", err);
  process.exit(1);
});
