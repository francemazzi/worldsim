import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runScenario } from "../../evaluation/run-evaluation.js";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import { loadScenario } from "../../src/scenario/createScenario.js";
import type { InterventionRecord, WorldIntervention } from "../../src/types/InterventionTypes.js";
import type { WorldSimPlugin } from "../../src/types/PluginTypes.js";
import type { Rule } from "../../src/types/RulesTypes.js";
import type { SenseConfig } from "../../src/types/PerceptionTypes.js";
import type { WorldConfig } from "../../src/types/WorldTypes.js";
import { buildWorld, loadMicroScenario } from "../integration/helpers/emergenceStudyHarness.js";
import { promptRecorder, type RecordedPrompt, ticksWith } from "../helpers/promptRecorder.js";

const HERE = { latitude: 45, longitude: 9 };
const FAR = { latitude: 46, longitude: 9 };
const RULE: Rule = {
  id: "water", priority: 1, scope: "all", instruction: "RULE-MARKER", enforcement: "hard",
};
const ALL = ["a", "b", "c"];

beforeEach(() => {
  for (const method of ["log", "warn"] as const) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function world(options: {
  interventions?: WorldIntervention[];
  config?: Partial<WorldConfig>;
  plugin?: Partial<WorldSimPlugin>;
  senses?: SenseConfig[];
} = {}) {
  const { prompts, adapterFactory } = promptRecorder();
  const engine = new WorldEngine({
    initiativeInterval: 1,
    worldId: "interventions",
    maxTicks: 7,
    llm: { baseURL: "http://unused.test", apiKey: "test", model: "m" },
    adapterFactory,
    ...options.config,
  });
  for (const id of ALL) {
    engine.addAgent({
      id,
      role: "person",
      name: id,
      systemPrompt: `AGENT-${id}`,
      profile: { name: id, personality: [], goals: ["live"], location: { current: id === "c" ? FAR : HERE } },
      ...(options.senses ? { senses: options.senses } : {}),
    });
  }
  if (options.plugin) engine.use({ name: "hook", version: "1.0.0", ...options.plugin });
  for (const intervention of options.interventions ?? []) engine.intervene(intervention);
  return {
    engine,
    prompts,
    /** `"agent@tick"` for each prompt that contains the marker. */
    seen: (marker: string) => prompts
      .filter((p) => p.text.includes(marker))
      .map((p) => `${ALL.find((id) => p.text.includes(`AGENT-${id}`))}@${p.tick}`)
      .sort(),
    log: (type: string) => engine.getEventLog().filter((e) => e.type === type).map((e) => e.payload),
  };
}

describe.each(["legacy", "perception"] as const)("interventions in %s mode", (mode) => {
  const config = { interaction: { mode } };

  it("sends a private message to its recipient only, once, at its tick", async () => {
    const { engine, seen, log } = world({
      config,
      interventions: [{ id: "tip", atTick: 5, cause: "test", privateMessage: { to: ["b"], text: "SECRET" } }],
    });
    await engine.start();
    expect(seen("SECRET")).toEqual(["b@5"]);
    expect(log("intervention:applied")).toEqual([{
      interventionId: "tip", tick: 5, cause: "test", privateMessage: { recipients: ["b"], unreachable: [] },
    }]);
    expect(JSON.stringify(engine.getEventLog())).not.toContain("SECRET");
  });

  it("tells everyone about a public event", async () => {
    const { engine, seen, log } = world({
      config,
      interventions: [{ id: "news", atTick: 3, publicEvent: { text: "NEWS" } }],
    });
    await engine.start();
    expect(seen("NEWS")).toEqual(["a@3", "b@3", "c@3"]);
    expect(log("intervention:applied")).toEqual([{
      interventionId: "news", tick: 3, publicEvent: { text: "NEWS", recipients: ALL, cancelled: false },
    }]);
  });

  it("changes the rules from its tick on", async () => {
    const inContext: Record<number, boolean> = {};
    const loaded = vi.fn(async () => {});
    const { engine, prompts, log } = world({
      config,
      plugin: { onRulesLoaded: loaded },
      interventions: [
        { id: "law", atTick: 3, rulesPatch: { add: [RULE] } },
        { id: "repeal", atTick: 5, rulesPatch: { remove: ["water"] } },
      ],
    });
    engine.use({
      name: "after-tick", version: "1.0.0",
      onAgentActionsBatch: async (_actions, ctx) => {
        inContext[ctx.tickCount] = engine.getRulesContext()!.getRuleById("water") !== undefined;
      },
    });
    await engine.start();
    expect(ticksWith(prompts, "RULE-MARKER")).toEqual([3, 4]);
    expect(inContext).toEqual({ 1: false, 2: false, 3: true, 4: true, 5: false, 6: false, 7: false });
    expect(loaded).toHaveBeenCalledTimes(3);
    expect(log("intervention:applied")).toEqual([
      { interventionId: "law", tick: 3, rulesPatch: { added: ["water"], removed: [] } },
      { interventionId: "repeal", tick: 5, rulesPatch: { added: [], removed: ["water"] } },
    ]);
  });
});

describe("a public event with a channel", () => {
  const event = { id: "bang", atTick: 2, publicEvent: { text: "BANG", channel: "sound" as const, position: HERE } };
  const perception = { interaction: { mode: "perception" as const, stimulusRetentionTicks: 1 } };
  const senses: SenseConfig[] = [{ channel: "sound", radiusKm: 0.05 }];

  it("is noticed only by those who can perceive it", async () => {
    const { engine, seen, log } = world({ config: perception, senses, interventions: [event] });
    await engine.start();
    expect(seen("BANG")).toEqual(["a@2", "b@2"]);
    expect(log("intervention:applied")).toMatchObject([{ publicEvent: { recipients: ["a", "b"] } }]);
  });

  it("can be cancelled by a plugin, and the log says so", async () => {
    const { engine, seen, log } = world({
      config: perception, senses, interventions: [event], plugin: { onStimulusEmit: async () => null },
    });
    await engine.start();
    expect(seen("BANG")).toEqual([]);
    expect(log("intervention:applied")).toMatchObject([{ publicEvent: { recipients: [], cancelled: true } }]);
  });

  it("reaches everyone in legacy mode, which has no senses", async () => {
    const { engine, seen } = world({ interventions: [event] });
    await engine.start();
    expect(seen("BANG")).toEqual(["a@2", "b@2", "c@2"]);
  });
});

describe("when an intervention is applied", () => {
  it.each([4, 5, 6])("is not repeated by a pause and resume at tick %i", async (pauseAt) => {
    const { engine, seen, log } = world({
      interventions: [{ id: "tip", atTick: 5, privateMessage: { to: ["b"], text: "SECRET" } }],
    });
    engine.on("tick", (tick) => {
      if (tick === pauseAt) void engine.pause();
    });
    await engine.start();
    expect(engine.getStatus()).toBe("paused");
    await engine.resume();
    expect(engine.getContext().tickCount).toBe(7);
    expect(seen("SECRET")).toEqual(["b@5"]);
    expect(log("intervention:applied")).toHaveLength(1);
  });

  it("can be declared during the run, for the current tick or a later one", async () => {
    const { engine, seen } = world();
    const errors: unknown[] = [];
    engine.on("tick", (tick) => {
      if (tick !== 3) return;
      engine.intervene({ id: "now", publicEvent: { text: "NOW" } });
      engine.intervene({ id: "later", atTick: 6, privateMessage: { to: ["a"], text: "LATER" } });
      for (const wrong of [
        { id: "past", atTick: 2, publicEvent: { text: "x" } },
        { id: "nobody", atTick: 6, privateMessage: { to: ["zoe"], text: "x" } },
      ]) {
        try {
          engine.intervene(wrong);
        } catch (error) {
          errors.push((error as Error).message);
        }
      }
    });
    await engine.start();
    expect(seen("NOW")).toEqual(["a@3", "b@3", "c@3"]);
    expect(seen("LATER")).toEqual(["a@6"]);
    expect(errors).toEqual([expect.stringContaining("tick 2"), expect.stringContaining("zoe")]);
  });

  it("names the recipients that had been stopped", async () => {
    const { engine, log } = world({
      interventions: [{ id: "tip", atTick: 4, privateMessage: { to: ["a", "b"], text: "SECRET" } }],
    });
    engine.on("tick", (tick) => {
      if (tick === 2) engine.stopAgent("b");
    });
    await engine.start();
    expect(log("intervention:applied")).toMatchObject([
      { privateMessage: { recipients: ["a"], unreachable: ["b"] } },
    ]);
  });

  it("ends the run, without a record, if the rules cannot be applied", async () => {
    const { engine, log, prompts } = world();
    engine.on("tick", (tick) => {
      if (tick === 2) {
        engine.intervene({ id: "bad", publicEvent: { text: "NEWS" }, rulesPatch: { remove: ["missing"] } });
      }
    });
    await expect(engine.start()).rejects.toThrow("missing");
    expect(log("intervention:applied")).toEqual([]);
    expect(log("intervention:failed")).toMatchObject([{ interventionId: "bad" }]);
    expect(ticksWith(prompts, "NEWS")).toEqual([]);
    expect(engine.getStatus()).toBe("stopped");
  });
});

describe("a wrong intervention", () => {
  const event = { text: "x" };
  it.each<[string, WorldIntervention[], string]>([
    ["unknown recipient", [{ id: "i", atTick: 1, privateMessage: { to: ["zoe"], text: "x" } }], "zoe"],
    ["tick after the end", [{ id: "i", atTick: 8, publicEvent: event }], "ends at tick 7"],
    ["missing rule file", [{ id: "i", atTick: 2, rulesPatch: { json: ["missing.json"] } }], "missing.json"],
    ["rule not in force", [{ id: "i", atTick: 2, rulesPatch: { remove: ["water"] } }], "not in force"],
    ["rule added twice", [
      { id: "i", atTick: 2, rulesPatch: { add: [RULE] } },
      { id: "j", atTick: 3, rulesPatch: { add: [RULE] } },
    ], "already in force"],
  ])("makes the start fail before any model call: %s", async (_name, interventions, message) => {
    const { engine, prompts } = world({ interventions });
    await expect(engine.start()).rejects.toThrow(message);
    expect(prompts).toEqual([]);
    expect(engine.getContext().tickCount).toBe(0);
  });

  it.each<[string, object, string]>([
    ["no effect", { id: "i", atTick: 1 }, "it needs a"],
    ["an unknown field", { id: "i", atTick: 1, announcement: "x" }, "announcement"],
    ["tick 0", { id: "i", atTick: 0, publicEvent: event }, "atTick"],
    ["a sound without a position", { id: "i", publicEvent: { ...event, channel: "sound" } }, "position"],
  ])("is refused when it is declared: %s", (_name, intervention, message) => {
    expect(() => world().engine.intervene(intervention as WorldIntervention)).toThrow(message);
  });

  it("is refused when its id is taken", () => {
    const { engine } = world({ interventions: [{ id: "i", publicEvent: event }] });
    expect(() => engine.intervene({ id: "i", publicEvent: event })).toThrow("already declared");
  });
});

describe("the runners", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "worldsim-interventions-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  /** In every prompt from `tick` on, and in none before. Tired agents may skip a tick. */
  const expectFrom = (prompts: RecordedPrompt[], marker: string, tick: number) => {
    expect(prompts.filter((p) => p.tick >= tick && !p.text.includes(marker))).toEqual([]);
    expect(ticksWith(prompts, marker)[0]).toBe(tick);
  };
  const applied = (engine: WorldEngine) => engine.getEventLog()
    .filter((e) => e.type === "intervention:applied").map((e) => e.payload as InterventionRecord);

  it("loadScenario applies the trigger, and finishes the relationships before tick 1", async () => {
    await writeFile(join(dir, "new.json"), JSON.stringify({ name: "new", rules: [RULE] }));
    const { prompts, adapterFactory } = promptRecorder();
    const { engine, graphStore, getReport } = loadScenario({
      name: "loader",
      maxTicks: 4,
      tickIntervalMs: 0,
      agents: ["a", "b"].map((id) => ({ id, role: "person", name: id, iterationsPerTick: 1, initiativeInterval: 1 })),
      initialRelationships: [{ from: "a", to: "b", type: "friend" }],
      trigger: { atTick: 3, announcement: "NEWS", addRules: [join(dir, "new.json")] },
    }, { baseURL: "http://unused.test", apiKey: "test", model: "m" }, { adapterFactory });
    const add = graphStore.addRelationship.bind(graphStore);
    vi.spyOn(graphStore, "addRelationship").mockImplementation(async (relationship) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      await add(relationship);
    });
    let seeded: unknown;
    engine.use({
      name: "first-tick", version: "1.0.0",
      onWorldTick: async (tick) => {
        if (tick === 1) seeded = await graphStore.getRelationship("a", "b", "friend");
      },
    });
    await engine.start();
    expect(seeded).toMatchObject({ from: "a", to: "b" });
    expect(ticksWith(prompts, "NEWS")).toEqual([3]);
    expect(ticksWith(prompts, "RULE-MARKER")).toEqual([3, 4]);
    expect(applied(engine)).toMatchObject([
      { interventionId: "trigger", tick: 3, rulesPatch: { added: ["water"] } },
    ]);
    expect(getReport()!.timeline.filter((e) => e.type === "policy_trigger")).toMatchObject([
      { tick: 3, description: "NEWS" },
    ]);
  });

  it.each([
    ["water-rationing", "ANNUNCIO DEL SINDACO", "NUOVA POLITICA: A causa", 10],
    ["price-shock", "EMERGENZA MERCATO", "EMERGENZA: Il prezzo del grano", 8],
  ])("the evaluation runner applies the trigger of %s", async (name, announcement, rule, tick) => {
    const { prompts, adapterFactory } = promptRecorder();
    await runScenario(name, {
      silent: true,
      resultsDir: dir,
      engine: { adapterFactory, tickIntervalMs: 0, llm: { baseURL: "http://unused.test", apiKey: "test", model: "m" } },
    });
    expect(ticksWith(prompts, announcement)).toEqual([tick]);
    expectFrom(prompts, rule, tick);
  });

  it("the rumour of the evaluation scenario reaches one agent only", async () => {
    const { prompts, adapterFactory } = promptRecorder();
    await runScenario("rumor-spread", {
      silent: true,
      resultsDir: dir,
      engine: { adapterFactory, tickIntervalMs: 0, llm: { baseURL: "http://unused.test", apiKey: "test", model: "m" } },
    });
    const told = prompts.filter((p) => p.text.includes("centro commerciale"));
    expect(new Set(told.map((p) => p.tick))).toEqual(new Set([5]));
    expect(told.every((p) => p.text.includes("Massimo"))).toBe(true);
    expect(told).toHaveLength(1);
  });

  it("the emergence harness changes the world, not only the report", async () => {
    const { prompts, adapterFactory } = promptRecorder();
    const scenario = loadMicroScenario();
    const { engine, reportHandle } = buildWorld("mixed", {
      scenario,
      adapterFactory,
      models: { modelA: "a", modelB: "b", maxTicks: 6, maxConcurrent: 2 },
    });
    await engine.start();
    const at = prompts.filter((p) => p.tick === 4);
    expect(ticksWith(prompts, "EMERGENCY COUNCIL ANNOUNCEMENT")).toEqual([4]);
    expect(at.every((p) => p.text.includes("EMERGENCY COUNCIL ANNOUNCEMENT"))).toBe(true);
    for (const { role, name } of scenario.agents) {
      if (role === "person") expect(at.some((p) => p.text.includes(`You are ${name}`))).toBe(true);
    }
    expectFrom(prompts, "Shared compute credits are rationed", 4);
    expect(applied(engine)).toHaveLength(1);
    expect(reportHandle.getReport()!.timeline.filter((e) => e.type === "policy_trigger")).toHaveLength(1);
  });
});
