import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import {
  FiniteResourcesPlugin,
  type FiniteResourcesOptions,
} from "../../src/plugins/built-in/FiniteResourcesPlugin.js";
import { NeedsSatisfierPlugin } from "../../src/plugins/built-in/NeedsSatisfierPlugin.js";
import { compileScenario } from "../../src/scenario/compileScenario.js";
import type { AgentConfig, AgentMessage } from "../../src/types/AgentTypes.js";
import type { Entity } from "../../src/types/EntityTypes.js";
import type { AgentTool } from "../../src/types/PluginTypes.js";
import type { WorldConfig, WorldEvent } from "../../src/types/WorldTypes.js";

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

const THIRST = 0.8;
const well = (quantity: number, overrides: Partial<Entity> = {}): Entity => ({
  id: "well", kind: "object", name: "Pozzo", state: { quantity }, affordances: [{ verb: "drink", consumes: 1 }], ...overrides,
});
const drink = { entityId: "well", verb: "drink" };
const SAYS_IT_DRINKS = '{"actionType":"interact","content":"I drink water from the well."}';
const OBSERVES = '{"actionType":"observe","content":"ok"}';

interface Options {
  agents?: string[];
  entities?: Entity[];
  /** What each agent calls `use_entity` with, in its first turn. Nothing: it only answers. */
  use?: unknown;
  answer?: string;
  blocks?: boolean;
  maxTicks?: number;
  config?: Partial<WorldConfig>;
  agent?: Partial<AgentConfig>;
  resources?: FiniteResourcesOptions | null;
  prepare?: (engine: WorldEngine, plugin: FiniteResourcesPlugin) => void;
}

async function run({
  agents = ["a"], entities = [well(1)], use, answer = OBSERVES, blocks, maxTicks = 1, config, agent, resources = {}, prepare,
}: Options) {
  const heard: string[] = [];
  const called = new Set<string>();
  const engine = new WorldEngine({
    worldId: "w", maxTicks, interaction: { mode: "perception" }, llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
    adapterFactory: ({ model }) => {
      const chat = async (messages: AgentMessage[], tools: AgentTool[] = []): Promise<LLMResponse> => {
        if (model === "governor") {
          const actions = messages.at(-1)!.content.split("\n").flatMap((line) => (line.startsWith("{") ? [JSON.parse(line)] : []));
          return { content: JSON.stringify(actions.map(({ actionId }) => ({ actionId, verdict: "blocked", reason: "no" }))) };
        }
        heard.push(...messages.filter(({ role }) => role === "tool").map(({ content }) => content));
        if (use && !called.has(model!) && tools.some(({ name }) => name === "use_entity")) {
          called.add(model!);
          return { content: "", toolCalls: [{ id: "1", name: "use_entity", arguments: use as Record<string, unknown> }] };
        }
        return { content: answer };
      };
      return { chat: (messages) => chat(messages), chatWithTools: chat };
    },
    ...(blocks ? { governance: { mode: "enforce" as const } } : {}),
    ...config,
  });
  const plugin = new FiniteResourcesPlugin(resources ?? {});
  if (resources) engine.use(plugin);
  engine.use(new NeedsSatisfierPlugin());
  for (const entity of entities) engine.addEntity(entity);
  for (const id of agents) {
    engine.addAgent({
      id, name: id, role: "person", iterationsPerTick: 1, llm: { model: id },
      needs: { needs: [{ id: "thirst", value: THIRST }] }, ...agent,
    } as AgentConfig);
  }
  if (blocks) engine.addAgent({ id: "gov", name: "gov", role: "control", llm: { model: "governor" } } as AgentConfig);
  const satisfied: Record<string, number> = {};
  engine.use({
    name: "spy", version: "1",
    // What was satisfied counts from the next tick of the need, so tick it here.
    async afterTick() {
      const tracker = engine.getNeedsTracker();
      for (const id of agents) satisfied[id] = Number((THIRST - tracker.tick(id)!.needs[0]!.value).toFixed(6)) + (satisfied[id] ?? 0);
    },
  });
  prepare?.(engine, plugin);
  const events: WorldEvent[] = [];
  engine.on("event", (event: WorldEvent) => { events.push(event); });
  await engine.start();
  return { engine, plugin, heard, satisfied, events, quantity: () => engine.getEntity("well")?.state?.["quantity"] };
}

describe("drinking from a well", () => {
  it("takes a unit and quenches the thirst", async () => {
    const { quantity, satisfied, plugin, heard } = await run({ entities: [well(3)], use: drink });
    expect(quantity()).toBe(2);
    expect(satisfied["a"]).toBeGreaterThan(0);
    expect(plugin.balances()).toEqual([{ entityId: "well", initial: 3, added: 0, taken: 1, quantity: 2, unexplained: 0 }]);
    expect(JSON.parse(heard[0]!)).toMatchObject({ verb: "drink", taken: 1, remaining: 2 });
  });

  it("fails when the well is empty, tells the agent and leaves the thirst as it was", async () => {
    const { quantity, satisfied, heard } = await run({ entities: [well(0)], use: drink });
    expect(quantity()).toBe(0);
    expect(satisfied["a"]).toBe(0);
    expect(heard[0]).toContain("Pozzo does not have enough");
  });

  it.each(["observe", "enforce"] as const)("gives one unit to exactly one of two agents in %s mode", async (mode) => {
    const { quantity, satisfied, heard } = await run({ agents: ["a", "b"], use: drink, config: { governance: { mode } } });
    expect(quantity()).toBe(0);
    expect(Object.values(satisfied).filter((amount) => amount > 0)).toHaveLength(1);
    expect(heard.filter((text) => text.includes("does not have enough"))).toHaveLength(1);
  });

  it("checks again when it takes the unit, after the action was allowed", async () => {
    const plugin = new FiniteResourcesPlugin();
    const { engine } = await run({ resources: null, entities: [], prepare: (world) => { world.use(plugin).addEntity(well(1)); } });
    const [tool] = plugin.tools;
    const ctx = { worldId: "w", tickCount: 1, startedAt: new Date(0), metadata: { currentAgentId: "a" } };
    expect(await Promise.all([tool!.validate!(drink, ctx), tool!.validate!(drink, ctx)])).toEqual([undefined, undefined]);
    const results = await Promise.all([tool!.execute(drink, ctx), tool!.execute(drink, ctx)]);
    expect(results.filter((result) => "error" in (result as object))).toHaveLength(1);
    expect(engine.getEntity("well")?.state?.["quantity"]).toBe(0);
  });

  it("takes nothing when the action is blocked", async () => {
    const { quantity, satisfied, plugin } = await run({ entities: [well(3)], use: drink, blocks: true, prepare: (engine) => {
      engine.use({ name: "no-drinking", version: "1", validate: async ({ actionType }) => (actionType === "tool_call" ? { verdict: "blocked", reason: "forbidden" } : undefined) });
    } });
    expect(quantity()).toBe(3);
    expect(satisfied["a"]).toBe(0);
    expect(plugin.balances()[0]).toMatchObject({ taken: 0, unexplained: 0 });
  });
});

describe("describing an act", () => {
  it.each([
    ["in words", SAYS_IT_DRINKS],
    ["as data", '{"actionType":"interact","content":{"verb":"drink","taken":1,"remaining":9}}'],
  ])("%s neither uses nor creates a resource", async (_how, answer) => {
    const { quantity, satisfied } = await run({ entities: [well(3)], answer });
    expect(quantity()).toBe(3);
    expect(satisfied["a"]).toBe(0);
  });

  it("still satisfies a need that no limited resource covers", async () => {
    const { satisfied } = await run({ entities: [], answer: SAYS_IT_DRINKS });
    expect(satisfied["a"]).toBeGreaterThan(0);
  });
});

describe("preconditions", () => {
  const ripe = (state: Entity["state"], requires: NonNullable<Entity["affordances"]>[number]["requires"]) =>
    [well(3, { state: { quantity: 3, ...state }, affordances: [{ verb: "drink", consumes: 1, requires }] })];
  const near = { latitude: 45, longitude: 9 };
  const at = (location: typeof near) => ({ profile: { name: "a", personality: [], goals: [], location: { current: location } } }) as Partial<AgentConfig>;

  it.each<[string, Options, string | undefined]>([
    ["a state of the target that is missing", { entities: ripe({}, { target: ["clean"] }) }, "clean"],
    ["a state of the target that is met", { entities: ripe({ clean: true }, { target: ["clean"] }) }, undefined],
    ["a state of the actor nobody checks", { entities: ripe({}, { actor: ["hands_free"] }) }, "hands_free"],
    ["a state of the actor that is met", { entities: ripe({}, { actor: ["hands_free"] }), resources: { actorMeets: () => true } }, undefined],
    ["a check of your own", { entities: [well(3)], resources: { check: ({ agentId }) => `${agentId} no` } }, "a no"],
    ["a well too far away", { entities: [well(3, { position: { latitude: 46, longitude: 9 } })], agent: at(near) }, "too far away"],
    ["a well close by", { entities: [well(3, { position: near })], agent: at(near) }, undefined],
    ["an unknown entity", { entities: [well(3)], use: { entityId: "sea", verb: "drink" } }, "does not exist"],
    ["a verb it does not offer", { entities: [well(3)], use: { entityId: "well", verb: "sell" } }, "sell"],
  ])("handles %s", async (_what, options, error) => {
    const { quantity, heard } = await run({ use: drink, ...options });
    expect(quantity()).toBe(error ? 3 : 2);
    expect(heard[0]).toContain(error ?? "remaining");
  });
});

describe("the balance", () => {
  it("closes for any sequence of uses, additions and interventions", async () => {
    for (let seed = 1; seed <= 100; seed++) {
      let state = seed;
      const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
      const consumes = 0.1 + random();
      const { plugin, engine } = await run({
        agents: [], entities: [well(random() * 10, { affordances: [{ verb: "drink", consumes }] })],
      });
      const [tool] = plugin.tools;
      const { initial } = plugin.balances()[0]!;
      let [added, successes] = [0, 0];
      for (let step = 0; step < 100; step++) {
        const kind = random();
        const before = engine.getEntity("well")!.state!["quantity"] as number;
        if (kind < 0.7) {
          const result = await tool!.execute(drink, { worldId: "w", tickCount: 1, startedAt: new Date(0), metadata: { currentAgentId: "a" } });
          if (!("error" in (result as object))) successes++;
        } else if (kind < 0.9) {
          const amount = random() * 2;
          plugin.add("well", amount);
          added += amount;
        } else {
          const after = random() * 5;
          engine.getEntity("well")!.state = { quantity: after };
          await plugin.onInterventionApplied({
            interventionId: "i", tick: 1, entityState: [{ entityId: "well", before: { quantity: before }, after: { quantity: after } }],
          });
          added += after - before;
        }
        expect(engine.getEntity("well")!.state!["quantity"]).toBeGreaterThanOrEqual(0);
      }
      const balance = plugin.balances()[0]!;
      expect(balance.quantity).toBeCloseTo(initial + added - successes * consumes, 6);
      expect(balance.unexplained).toBe(0);
    }
  });

  it("counts an intervention as added", async () => {
    const { plugin } = await run({ entities: [well(3)], prepare: (engine) => engine.intervene({ id: "drought", atTick: 1, entityState: { well: { quantity: 1 } } }) });
    expect(plugin.balances()[0]).toEqual({ entityId: "well", initial: 3, added: -2, taken: 0, quantity: 1, unexplained: 0 });
  });

  it("reports a quantity that something else changed", async () => {
    const { plugin } = await run({ entities: [well(3)], prepare: (engine) => engine.use({
      name: "leak", version: "1", async onWorldTick() { engine.getEntity("well")!.state = { quantity: 2 }; },
    }) });
    expect(plugin.balances()[0]!.unexplained).toBe(-1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"well" is off by -1'));
  });
});

describe("the declaration", () => {
  it("does not start a world that would ignore a limit", async () => {
    await expect(run({ resources: null })).rejects.toThrow("new FiniteResourcesPlugin()");
  });

  it.each<[string, Partial<Entity>, string]>([
    ["no quantity", { state: {} }, "quantity"],
    ["a negative use", { affordances: [{ verb: "drink", consumes: -1 }] }, "consumes"],
  ])("rejects %s, in a world and in a scenario", async (_what, overrides, error) => {
    const entity = well(1, overrides);
    await expect(run({ entities: [entity] })).rejects.toThrow(error);
    expect(() => compileScenario({ name: "s", agents: [{ id: "a", role: "person", name: "a" }], entities: [entity] })).toThrow(error);
  });

  it("adds the plugin to a scenario that needs it", () => {
    const plan = (entities: Entity[]) => compileScenario({ name: "s", agents: [{ id: "a", role: "person", name: "a" }], entities })
      .plugins.map(({ name }) => name);
    expect(plan([well(1)])).toContain("finite-resources");
    expect(plan([well(1, { affordances: [{ verb: "drink" }] })])).not.toContain("finite-resources");
  });
});
