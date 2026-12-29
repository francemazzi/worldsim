/**
 * Installs the packed library in empty projects and uses it as a consumer would: without any
 * optional driver, and with each driver on its own. Dependencies are the newest ones that
 * package.json allows, as for a new user, not the ones in the lockfile.
 *
 * Run `npm run build` first. Needs the npm registry.
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { simplePdf } from "./lib/simplePdf.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const { peerDependencies } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
  peerDependencies: Record<string, string>;
};

/** Features that need a driver, and the packages each one asks for. */
const FEATURES: Record<string, string[]> = {
  RedisMemoryStore: ["ioredis"],
  RedisFederationTransport: ["ioredis"],
  Neo4jGraphStore: ["neo4j-driver"],
  PgVectorStore: ["pg"],
  PgPersistenceStore: ["pg", "drizzle-orm"],
};
const PDF_RULES = "Reading rules from a PDF";
const DRIVER_SETS = [[], ["ioredis"], ["neo4j-driver"], ["pg"], ["pg", "drizzle-orm"], ["pdf-parse"]];
/** What a first installation may take, all packages included. It was 186 MB with a PDF reader for everyone (ADR 021). */
const MAX_INSTALLED_MB = 130;

const execute = promisify(execFile);
const workspace = realpathSync(mkdtempSync(join(tmpdir(), "worldsim-package-")));

async function run(cwd: string, command: string, args: string[], env = process.env): Promise<string> {
  try {
    return (await execute(command, args, { cwd, env, encoding: "utf8" })).stdout;
  } catch (error) {
    const { stdout, stderr } = error as { stdout: string; stderr: string };
    throw new Error(`${command} ${args.join(" ")} failed\n${stdout}${stderr}`, { cause: error });
  }
}

/** Script run in the project: loads both entry points, then creates every driver-backed feature. */
function consumer(load: string): string {
  return `${load}
const outcomes = {};
for (const name of ${JSON.stringify(Object.keys(FEATURES))}) {
  try {
    new core[name]();
    outcomes[name] = "created";
  } catch (error) {
    outcomes[name] = error.message;
  }
}
const chat = async () => ({ content: JSON.stringify({ actionType: "speak", content: "Good morning" }) });
const settings = {
  worldId: "consumer",
  maxTicks: 1,
  llm: { baseURL: "http://127.0.0.1", apiKey: "none", model: "none" },
  adapterFactory: () => ({ chat, chatWithTools: chat }),
};
const world = new core.WorldEngine(settings);
const said = [];
world.use({ name: "listener", version: "1.0.0", async onAgentAction(action) { said.push(action.payload); return action; } });
world.addAgent({ id: "ada", role: "person", name: "Ada", iterationsPerTick: 1 });
const withPdf = new core.WorldEngine({ ...settings, rulesPath: { pdf: ["rules.pdf"] } });
withPdf.start().then(
  () => { outcomes[${JSON.stringify(PDF_RULES)}] = "created"; },
  (error) => { outcomes[${JSON.stringify(PDF_RULES)}] = error.message; },
).then(() => world.start()).then(() => {
  console.log(JSON.stringify({ said, federation: typeof federation.FederationBus, outcomes }));
  process.exit(0); // Drivers may already be trying to connect.
});
`;
}

async function checkRuntime(project: string, installed: string[]): Promise<void> {
  for (const file of ["consumer.mjs", "consumer.cjs"]) {
    const result = JSON.parse((await run(project, "node", [file])).trim().split("\n").at(-1)!) as {
      said: unknown[];
      federation: string;
      outcomes: Record<string, string>;
    };
    assert.deepEqual(result.said, ["Good morning"], `${file}: the action of the agent was lost`);
    assert.equal(result.federation, "function", `${file}: worldsim/federation did not load`);
    for (const [feature, needs] of Object.entries({ ...FEATURES, [PDF_RULES]: ["pdf-parse"] })) {
      const missing = needs.find((name) => !installed.includes(name));
      const outcome = result.outcomes[feature];
      if (missing) assert.match(outcome!, new RegExp(`${feature} needs .*npm install ${missing}$`), file);
      else assert.equal(outcome, "created", `${file}: ${feature}`);
    }
  }
}

async function checkTypes(project: string): Promise<void> {
  writeFileSync(
    join(project, "consumer.mts"),
    `import { WorldEngine, InMemoryMemoryStore, type WorldConfig } from "worldsim";
import { FederationBus, type FederationTransport } from "worldsim/federation";
export const values: [typeof WorldEngine, typeof InMemoryMemoryStore, typeof FederationBus] = [WorldEngine, InMemoryMemoryStore, FederationBus];
export type Used = [WorldConfig, FederationTransport];
`,
  );
  writeFileSync(join(project, "consumer.cts"), readFileSync(join(project, "consumer.mts")));
  // Library declarations are checked too: they must not refer to an optional driver.
  await run(project, "node", [
    join(root, "node_modules/typescript/bin/tsc"),
    ...["--noEmit", "--strict", "--skipLibCheck", "false", "--target", "es2022"],
    ...["--module", "nodenext", "--types", "node", "consumer.mts", "consumer.cts"],
  ]);
}

/** What a new user sees first: no key, and any attempt to connect is an error. */
async function checkOfflineDemo(project: string): Promise<void> {
  writeFileSync(
    join(project, "no-network.cjs"),
    `require("node:net").Socket.prototype.connect = () => { throw new Error("The demo tried to use the network"); };\n`,
  );
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/_API_KEY$|^LLM_/.test(name)));
  const demo = (...name: string[]): Promise<string> => run(
    project,
    "node",
    ["--require", "./no-network.cjs", "node_modules/worldsim/dist/cli/bin.js", "demo", ...name, "--offline"],
    environment,
  );
  const office = await demo();
  assert.match(office, /Heard by: Nina, Omar\n/);
  assert.match(office, /Changed their decision: Nina, Omar, Lea\n/);
  assert.match(await demo("village"), /Changed their decision: Anna, Bruno, Carla\n/);
}

async function checkProject(tarball: string, drivers: string[]): Promise<void> {
  const label = drivers.join(" + ") || "no optional driver";
  const project = join(workspace, label.replace(/\W+/g, "-"));
  mkdirSync(project);
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "consumer", private: true }));
  writeFileSync(
    join(project, "consumer.mjs"),
    consumer(`import * as core from "worldsim";\nimport * as federation from "worldsim/federation";`),
  );
  writeFileSync(
    join(project, "consumer.cjs"),
    consumer(`const core = require("worldsim");\nconst federation = require("worldsim/federation");`),
  );

  writeFileSync(join(project, "rules.pdf"), simplePdf("Nobody waters after sunset"));
  await run(project, "npm", [
    ...["install", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund", "--loglevel=error"],
    tarball,
    ...drivers.map((name) => `${name}@${peerDependencies[name]}`),
  ]);
  await checkRuntime(project, drivers);
  if (drivers.length === 0) {
    const installed = Number((await run(project, "du", ["-sk", "node_modules"])).split("\t")[0]) / 1024;
    assert.ok(installed <= MAX_INSTALLED_MB, `A first installation takes ${Math.round(installed)} MB`);
    console.log(`Installed: ${Math.round(installed)} MB`);
    await checkTypes(project);
    assert.match(await run(project, "npx", ["--no-install", "worldsim", "--help"]), /WorldSim CLI/);
    await checkOfflineDemo(project);
  }
  console.log(`ok: ${label}`);
}

try {
  const [{ filename }] = JSON.parse(
    await run(root, "npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", workspace]),
  ) as [{ filename: string }];
  const results = await Promise.allSettled(DRIVER_SETS.map((set) => checkProject(join(workspace, filename), set)));
  const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason as unknown] : []));
  if (failures.length > 0) throw new AggregateError(failures, `${failures.length} of ${results.length} projects failed`);
} finally {
  rmSync(workspace, { recursive: true, force: true });
}
