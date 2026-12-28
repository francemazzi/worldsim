import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import { reportGeneratorPlugin } from "../../src/plugins/built-in/ReportGeneratorPlugin.js";
import { InMemoryGraphStore } from "../../src/stores/InMemoryGraphStore.js";
import { InMemoryMemoryStore } from "../../src/stores/InMemoryMemoryStore.js";
import type { AgentConfig, AgentMessage } from "../../src/types/AgentTypes.js";
import type { Stimulus } from "../../src/types/StimulusTypes.js";
import type { WorldConfig } from "../../src/types/WorldTypes.js";

const HERE = { latitude: 45, longitude: 9 };
const perception: Partial<WorldConfig> = {
  interaction: { mode: "perception", defaultSenses: [{ channel: "sound", radiusKm: 0.1 }, { channel: "language" }] },
};
const modes = [["legacy", {}], ["perception", perception]] as const;

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function person(id: string, extra: Partial<AgentConfig> = {}): AgentConfig {
  return {
    id, role: "person", name: id, iterationsPerTick: 1, llm: { model: id },
    initialState: { energy: 90, goals: ["sell fruit"] },
    profile: { name: id, personality: [], goals: ["sell fruit"], location: { current: HERE } },
    ...extra,
  };
}

/** Agents answer `says[id][tick]`, or observe in silence. Returns the ticks in which each one asked the model. */
async function run(options: {
  agents?: AgentConfig[];
  world?: Partial<WorldConfig>;
  says?: Record<string, Record<number, string>>;
  prepare?: (engine: WorldEngine) => void;
}) {
  const asked: Record<string, number[]> = {};
  const engine: WorldEngine = new WorldEngine({
    worldId: "quiet", maxTicks: 6, initiativeInterval: 100,
    llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
    adapterFactory: ({ model }) => {
      const chat = async (_messages: AgentMessage[]) => {
        const tick = engine.getMessageBus().currentTick;
        (asked[model] ??= []).push(tick);
        const words = options.says?.[model]?.[tick];
        return { content: JSON.stringify(words ? { actionType: "speak", content: words } : { actionType: "observe", content: "" }) };
      };
      return { chat, chatWithTools: chat };
    },
    ...options.world,
  });
  const { plugin, getReport } = reportGeneratorPlugin({ engine });
  engine.use(plugin);
  for (const agent of options.agents ?? [person("ada")]) engine.addAgent(agent);
  options.prepare?.(engine);
  await engine.start();
  return { asked, engine, metrics: getReport()!.metrics };
}

describe.each(modes)("a quiet world in %s mode", (_mode, world) => {
  it("asks the model once, and then only by the initiative interval", async () => {
    expect((await run({ world })).asked.ada).toEqual([1]);
    expect((await run({ world: { ...world, initiativeInterval: 3 } })).asked.ada).toEqual([1, 4]);
    expect((await run({ world, agents: [person("ada", { initiativeInterval: 2 })] })).asked.ada).toEqual([1, 3, 5]);
    expect((await run({ world, agents: [person("ada", { alwaysThink: true })] })).asked.ada).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("counts the turns without a call, which cost no energy", async () => {
    const energy = ({ engine }: { engine: WorldEngine }) => engine.getAgent("ada")!.getInternalState().energy;
    const quiet = await run({ world });
    expect(quiet.metrics.quietTurns).toBe(5);
    expect(energy(quiet)).toBe(energy(await run({ world: { ...world, maxTicks: 1 } })));
  });

  it("loads neither memories nor relationships for them", async () => {
    const graphStore = new InMemoryGraphStore();
    const memoryStore = new InMemoryMemoryStore();
    const relationships = vi.spyOn(graphStore, "getRelationships");
    const memories = vi.spyOn(memoryStore, "getRecent");
    await run({ world: { ...world, graphStore, memoryStore } });
    expect(relationships.mock.calls.filter(([query]) => query.agentId === "ada" && query.limit === 10)).toHaveLength(1);
    expect(memories).toHaveBeenCalledTimes(1);
  });

  it("wakes the reader of a private message on its tick", async () => {
    const { asked } = await run({
      world,
      agents: [person("ada"), person("bob")],
      prepare: (engine) => engine.intervene({ id: "sms", atTick: 4, privateMessage: { to: ["bob"], text: "Come home" } }),
    });
    expect(asked).toEqual({ ada: [1], bob: [1, 4] });
  });

  it("wakes everyone when the rules change", async () => {
    const { asked } = await run({
      world,
      prepare: (engine) => engine.intervene({
        id: "law", atTick: 5,
        rulesPatch: { add: [{ id: "r", priority: 1, scope: "all", instruction: "No water", enforcement: "hard" }] },
      }),
    });
    expect(asked.ada).toEqual([1, 5]);
  });

  it("wakes an agent for its turn in a conversation, not for the turns of others", async () => {
    const { asked } = await run({
      world,
      agents: [person("ada"), person("bob")],
      prepare: (engine) => engine.on("tick", (tick) => {
        if (tick === 2) engine.createConversation("ada", ["bob"]);
      }),
    });
    expect(asked.ada!.concat(asked.bob!).filter((tick) => tick > 2).length).toBeGreaterThan(0);
    const both = asked.ada!.filter((tick) => tick > 2 && asked.bob!.includes(tick));
    expect(both.length).toBeLessThan(4);
  });
});

it("thinks at every tick by default in legacy mode, where a skipped turn loses speech", async () => {
  expect((await run({ world: { initiativeInterval: undefined } })).asked.ada).toEqual([1, 2, 3, 4, 5, 6]);
  expect((await run({ world: { ...perception, initiativeInterval: undefined } })).asked.ada).toEqual([1, 6]);
});

describe("in perception mode", () => {
  it("wakes only the people a sentence reaches, once", async () => {
    const far = { ...HERE, latitude: 46 };
    const { asked } = await run({
      world: perception,
      agents: [
        person("ada", { alwaysThink: true }),
        person("bob"),
        person("eve", { profile: { name: "eve", personality: [], goals: ["rest"], location: { current: far } } }),
      ],
      says: { ada: { 3: "The well is dry" } },
    });
    expect(asked.bob).toEqual([1, 4]);
    expect(asked.eve).toEqual([1]);
  });

  it("does not wake an agent for what stays below its attention threshold", async () => {
    const heard = (threshold: number) => run({
      world: perception,
      agents: [person("ada", { alwaysThink: true }), person("bob", { attention: { threshold } })],
      says: { ada: { 3: "Nice weather" } },
    });
    expect((await heard(0.99)).asked.bob).toEqual([1]);
    expect((await heard(0.01)).asked.bob).toHaveLength(2);
  });

  it("wakes an agent when a need becomes urgent", async () => {
    const { asked } = await run({
      world: { ...perception, maxTicks: 12 },
      agents: [person("ada", { needs: { needs: [{ id: "hunger", value: 0.5, decayPerTick: 0.05, activationThreshold: 0.72 }] } })],
    });
    expect(asked.ada!.slice(0, 2)).toEqual([1, 6]);
  });

  it("lets a plugin bring a percept to an agent that hears nothing", async () => {
    const thunder: Stimulus = {
      id: "thunder", kind: "signal", channel: "sound", source: { id: "sky", kind: "world" }, tick: 4, intensity: 1, payload: "thunder",
    };
    const { asked } = await run({
      world: perception,
      prepare: (engine) => engine.use({
        name: "omen", version: "1.0.0",
        onPerceptsGathered: async (_agentId, percepts, ctx) =>
          ctx.tickCount === 4 ? [...percepts, { stimulus: thunder, via: "sound", distanceKm: 0, perceivedIntensity: 1, tick: 4 }] : percepts,
      }),
    });
    expect(asked.ada).toEqual([1, 4]);
  });
});

it("refuses an interval below 1", () => {
  const world = (initiativeInterval: number) => new WorldEngine({
    initiativeInterval, llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
  });
  expect(() => world(0)).toThrow("initiativeInterval");
  expect(() => world(1)).not.toThrow();
});
