import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { runScenario, SCENARIO_NAMES } from "../../evaluation/run-evaluation.js";
import { runScenarioFile } from "../../src/cli/runScenarioFile.js";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import { compileScenario, compileScenarioFile, ScenarioError } from "../../src/scenario/compileScenario.js";
import { createScenario, loadScenario } from "../../src/scenario/createScenario.js";
import { StudioServer } from "../../src/studio/StudioServer.js";
import type { ScenarioConfig } from "../../src/types/ScenarioTypes.js";
import { promptRecorder, ticksWith } from "../helpers/promptRecorder.js";

const ROOT = resolve(import.meta.dirname, "../..");
const FIXTURE = join(ROOT, "tests/fixtures/one-experiment.json");
const DEMO = join(ROOT, "examples/community-demo/scenario.json");
const LLM = { baseURL: "http://unused.test", apiKey: "test", model: "m" };

let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const person = (id: string) => ({ id, role: "person" as const, name: id });
const scenario = (overrides: object = {}): ScenarioConfig =>
  ({ name: "S", maxTicks: 5, tickIntervalMs: 0, agents: [person("a"), person("b")], ...overrides });
function problems(overrides: object, options = {}): string[] {
  try {
    compileScenario(scenario(overrides), options);
  } catch (error) {
    expect(error).toBeInstanceOf(ScenarioError);
    return (error as ScenarioError).problems;
  }
  return [];
}

describe("bundled scenarios", () => {
  it.each([
    ...SCENARIO_NAMES.map((name) => `evaluation/scenarios/${name}/scenario.json`),
    "examples/community-demo/scenario.json",
    "examples/office-launch/scenario.json",
    "examples/village-well/scenario.json",
    "examples/realistic-village/scenario.json",
    "tests/fixtures/emergence-micro/scenario.json",
  ])("%s compiles, with nothing left unread", (path) => {
    const plan = compileScenarioFile(join(ROOT, path));
    expect(plan.version).toBe(1);
    expect(plan.warnings).toEqual([]);
    expect(JSON.parse(JSON.stringify(plan))).toEqual(plan);
  });
});

describe("mistakes", () => {
  it.each<[string, object, string]>([
    ["an unknown recipient", { interventions: [{ id: "x", privateMessage: { to: ["zoe"], text: "t" } }] },
      'Intervention "x" is addressed to "zoe", who is not a person agent.'],
    ["an unknown agent in a relationship", { initialRelationships: [{ from: "a", to: "zoe", type: "friend" }] },
      'Relationship "friend" from "a" to "zoe": there is no agent "zoe".'],
    ["an unknown target of an agent", { agents: [{ ...person("a"), relationships: [{ target: "zoe", type: "friend" }] }] },
      'Agent "a" has a relationship with "zoe", who does not exist.'],
    ["an unknown entity", { interventions: [{ id: "x", entityState: { well: { litres: 1 } } }] },
      'Intervention "x" changes entity "well", which does not exist.'],
    ["a duplicate agent", { agents: [person("a"), person("a")] }, 'Agent id "a" is used more than once.'],
    ["a duplicate intervention", {
      trigger: { atTick: 1, announcement: "n" }, interventions: [{ id: "trigger", publicEvent: { text: "n" } }],
    }, 'Intervention id "trigger" is used more than once.'],
    ["an intervention after the end", { interventions: [{ id: "x", atTick: 6, publicEvent: { text: "n" } }] },
      'Intervention "x" is set for tick 6, but the run ends at tick 5.'],
    ["a missing rules file", { rules: { json: ["none.json"] } }, `Rules file not found: ${join("/base", "none.json")}`],
    ["a missing rules file of an intervention", { interventions: [{ id: "x", rulesPatch: { json: ["none.json"] } }] },
      `Intervention "x": rules file not found: ${join("/base", "none.json")}`],
    ["a missing recording", { dataSources: { weather: { provider: "open-meteo", latitude: 1, longitude: 1, recording: "w.json" } } },
      `Weather recording not found: ${join("/base", "w.json")}`],
    ["an intervention that does nothing", { interventions: [{ id: "x" }] },
      'Invalid intervention "x": it needs a privateMessage, a publicEvent, an entityState or a rulesPatch'],
  ])("%s is named", (_name, overrides, expected) => {
    expect(problems(overrides, { baseDir: "/base" })).toEqual([expected]);
  });

  it("are all reported together, with the field when the shape is wrong", () => {
    expect(problems({ agents: [person("a"), person("a")], rules: { json: ["none.json"] } })).toHaveLength(2);
    expect(problems({ maxTicks: 0, agents: [{ ...person("a"), role: "king" }] }).map((p) => p.split(":")[0]))
      .toEqual(["maxTicks", "agents.0.role"]);
    expect(() => compileScenario(null)).toThrow('Scenario "(no name)" is not valid');
  });

  it("in names are warnings, because the field would have no effect", () => {
    const { warnings } = compileScenario(scenario({ $schema: "s", intervention: [], agents: [{ ...person("a"), goal: "x" }] }));
    expect(warnings).toEqual([
      "The scenario has fields that nothing reads: intervention.", 'Agent "a" has fields that nothing reads: goal.',
    ]);
  });

  it("in references can be left for later", () => {
    expect(problems({ rules: { json: ["none.json"] } }, { validate: false })).toEqual([]);
  });
});

describe("the plan", () => {
  it("does not depend on the working directory", () => {
    const plan = compileScenarioFile(FIXTURE);
    expect(plan.rules.json).toEqual([join(dirname(FIXTURE), "one-experiment-rules.json")]);
    vi.spyOn(process, "cwd").mockReturnValue(tmpdir());
    expect(compileScenarioFile(FIXTURE)).toEqual(plan);
  });

  it("orders the interventions, trigger included, and writes out the defaults", () => {
    const plan = compileScenarioFile(FIXTURE);
    expect(plan.interventions.map(({ id, atTick }) => `${id}@${atTick}`))
      .toEqual(["opening@1", "trigger@2", "shortage@2", "tip@3"]);
    expect(plan.plugins.map(({ name }) => name)).toEqual(["relationships", "life-skills", "movement"]);
    expect(plan.agents[0]!.profile!.name).toBe("Ada");
    expect(compileScenario({ name: "S", agents: [person("a")] })).toMatchObject({ maxTicks: 30, tickIntervalMs: 2000 });
  });
});

describe("one file, one experiment", () => {
  let model: Server;
  let folder: string;
  const requests: string[] = [];
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "worldsim-scenario-"));
    // Answers depend only on the request, as with a model at temperature 0.
    model = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      requests.push(body);
      const content = body.includes("Ada")
        ? '{"actionType":"speak","target":"bruno","content":"Good morning"}'
        : '{"actionType":"observe","content":"ok"}';
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({
        id: "c", object: "chat.completion", created: 0, model: "m",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      }));
    });
    await new Promise<void>((done) => { model.listen(0, "127.0.0.1", done); });
  });
  afterAll(async () => {
    await new Promise((done) => { model.close(done); });
    await rm(folder, { recursive: true, force: true });
  });

  async function record(run: () => Promise<unknown>) {
    const engines = new Set<WorldEngine>();
    const start = WorldEngine.prototype.start;
    let finished: Promise<void> | undefined;
    const spy = vi.spyOn(WorldEngine.prototype, "start").mockImplementation(function (this: WorldEngine) {
      engines.add(this);
      finished = start.call(this);
      return finished;
    });
    requests.length = 0;
    await run();
    await vi.waitFor(() => expect(finished).toBeDefined());
    await finished;
    spy.mockRestore();
    const [engine] = engines;
    const stable = (value: unknown) => JSON.stringify(value, (key, field: unknown) =>
      (/^(id|.*[a-z]Id|timestamp|.*At|.*Ms)$/.test(key) && key !== "agentId" && key !== "interventionId" ? undefined : field));
    return {
      events: engine!.getEventLog().map(({ type, agentId, tick, payload }) => stable({ type, agentId, tick, payload })),
      stall: engine!.getEntity("stall")!.state,
      prompts: [...requests].sort(),
    };
  }

  it("gives the same events and prompts through CLI, Studio, evaluation and API", async () => {
    const llm = { baseURL: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`, apiKey: "test", model: "m" };
    const cli = await record(() => runScenarioFile(FIXTURE, { llm }));
    const evaluation = await record(() => runScenario(FIXTURE, {
      engine: { llm }, resultsDir: folder, outputName: "one", silent: true,
    }));
    const file = JSON.parse(await readFile(FIXTURE, "utf8")) as ScenarioConfig;
    const api = await record(() => loadScenario(file, llm, { baseDir: dirname(FIXTURE) }).engine.start());

    vi.stubEnv("OPENAI_API_KEY", "test");
    vi.stubEnv("OPENROUTER_API_KEY", "");
    vi.stubEnv("LLM_BASE_URL", llm.baseURL);
    vi.stubEnv("LLM_MODEL", "m");
    const server = new StudioServer({ port: 0, scenarioPresets: [
      { id: "one", name: "One", description: "", agentCount: 2, maxTicks: 3, scenario: file, baseDir: dirname(FIXTURE) },
    ] });
    await server.start();
    const address = (server as unknown as { httpServer: Server }).httpServer.address() as AddressInfo;
    const studio = await record(async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/scenario/start`, {
        method: "POST", headers: { "content-type": "application/json" }, body: '{"presetId":"one"}',
      });
      expect(await response.json()).toMatchObject({ started: true });
    });
    await server.close();

    expect(cli.events.filter((event) => event.includes("intervention:applied"))).toHaveLength(4);
    expect(cli.prompts.some((prompt) => prompt.includes("BASE-RULE"))).toBe(true);
    expect(cli.stall).toEqual({ price: 4, open: true });
    for (const other of [evaluation, api, studio]) expect(other).toEqual(cli);
  });
});

describe("a change of world data", () => {
  it("is logged, and reaches no agent by itself", async () => {
    const { prompts, adapterFactory } = promptRecorder();
    const plan = compileScenario(scenario({
      entities: [{ id: "well", kind: "object", state: { litres: 900, clean: true } }],
      interventions: [
        { id: "drought", atTick: 2, cause: "drought", entityState: { well: { litres: 100, warning: "DRY-WELL" } } },
        { id: "note", atTick: 4, privateMessage: { to: ["a"], text: "DRY-WELL" } },
      ],
      agents: ["a", "b"].map((id) => ({ ...person(id), systemPrompt: `AGENT-${id}`, profile: { goals: ["live"] } })),
    }));
    // Twice, because a plan can be run again.
    for (let run = 0; run < 2; run++) {
      prompts.length = 0;
      const { engine } = createScenario(plan, LLM, { adapterFactory });
      await engine.start();
      expect(engine.getEventLog().find((event) => event.type === "intervention:applied")).toMatchObject({
        tick: 2,
        payload: { cause: "drought", entityState: [
          { entityId: "well", before: { litres: 900 }, after: { litres: 100, warning: "DRY-WELL" } },
        ] },
      });
      expect(engine.getEntity("well")!.state).toEqual({ litres: 100, clean: true, warning: "DRY-WELL" });
      expect(ticksWith(prompts.filter((p) => p.text.includes("AGENT-a")), "DRY-WELL")[0]).toBe(4);
      expect(ticksWith(prompts.filter((p) => p.text.includes("AGENT-b")), "DRY-WELL")).toEqual([]);
    }
  });

  it("fails before the first tick when the entity does not exist", async () => {
    const engine = new WorldEngine({ llm: LLM, maxTicks: 1, adapterFactory: promptRecorder().adapterFactory });
    engine.intervene({ id: "x", entityState: { well: { litres: 1 } } });
    await expect(engine.start()).rejects.toThrow('Intervention "x" changes entities that do not exist: well.');
  });

  it("doubles the price of the price shock when it is announced", () => {
    const plan = compileScenarioFile(join(ROOT, "evaluation/scenarios/price-shock/scenario.json"));
    const [shortage, notice] = plan.interventions;
    const before = Number(plan.entities[0]!.state!["grainPriceEurPerKg"]);
    expect(shortage!.entityState!["grain-market"]!["grainPriceEurPerKg"]).toBe(before * 2);
    expect(notice!.publicEvent!.text).toContain("raddoppiato");
    expect(notice!.atTick).toBe(shortage!.atTick);
  });
});

describe("the demo", () => {
  const weather = JSON.stringify({
    current: { temperature_2m: 5, weather_code: 61 },
    daily: { time: ["2026-01-01"], temperature_2m_max: [6], temperature_2m_min: [1], precipitation_sum: [40] },
  });

  async function runDemo(liveData: boolean) {
    const network = vi.fn(async () => new Response(weather));
    vi.stubGlobal("fetch", network);
    const answers: unknown[] = [];
    let asked = 0;
    const { prompts, adapterFactory } = promptRecorder();
    await runScenarioFile(DEMO, {
      llm: LLM,
      liveData,
      engine: { tickIntervalMs: 0 },
      adapterFactory: (config) => {
        const adapter = adapterFactory(config);
        return { ...adapter, chatWithTools: async (messages, tools) => {
          const results = messages.filter((message) => message.role === "tool");
          answers.push(...results.map((message) => message.content));
          if (tools?.some((tool) => tool.name === "observe_environment") && asked++ === 0) {
            return { content: "", toolCalls: [{ id: "1", name: "observe_environment", arguments: { focus: "acqua" } }] };
          }
          return adapter.chat(messages);
        } };
      },
    });
    return { network, prompts, answers: answers.join("\n"), output: log.mock.calls.flat().join("\n") };
  }

  it("runs offline with recorded weather and shows before and after", async () => {
    const { network, prompts, answers, output } = await runDemo(false);
    expect(network).not.toHaveBeenCalled();
    expect(answers).toContain("critico, quasi secco");
    expect(ticksWith(prompts, "ANNUNCIO DEL SINDACO")[0]).toBe(4);
    expect(output).toMatch(/Tick 4: ANNUNCIO DEL SINDACO/);
    expect(output).toMatch(/before\s+after/);
  });

  it("asks for the current weather in live mode", async () => {
    const { network, answers } = await runDemo(true);
    expect(network).toHaveBeenCalled();
    expect(answers).toContain("normale");
  });
});
