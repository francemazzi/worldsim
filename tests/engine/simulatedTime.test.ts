import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { AgentConfig } from "../../src/types/AgentTypes.js";
import type { ActivitySchedule } from "../../src/types/ScheduleTypes.js";
import type { WorldConfig } from "../../src/types/WorldTypes.js";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const TICKS = 10;

function person(id: string, extra: Partial<AgentConfig> = {}): AgentConfig {
  return {
    id, role: "person", name: id, iterationsPerTick: 1, llm: { model: id },
    needs: {
      needs: [
        { id: "thirst", value: 0.1, decayPerTick: 0.02 },
        { id: "fatigue", value: 0.5, decayPerTick: 0.01 },
      ],
    },
    ...extra,
  };
}

/** Everyone observes in silence. Returns the needs at the end and how often each one asked the model. */
async function run(
  agents: AgentConfig[],
  options: { world?: Partial<WorldConfig>; answerMs?: number; prepare?: (engine: WorldEngine) => void } = {},
) {
  const calls: Record<string, number> = {};
  const engine = new WorldEngine({
    worldId: "time", maxTicks: TICKS, initiativeInterval: 1,
    interaction: { mode: "perception" },
    llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
    adapterFactory: ({ model }) => {
      const chat = async () => {
        calls[model] = (calls[model] ?? 0) + 1;
        if (options.answerMs) await new Promise((resolve) => setTimeout(resolve, options.answerMs));
        return { content: JSON.stringify({ actionType: "observe" }) };
      };
      return { chat, chatWithTools: chat };
    },
    ...options.world,
  });
  for (const agent of agents) engine.addAgent(agent);
  options.prepare?.(engine);
  await engine.start();
  const need = (agentId: string, needId: string) =>
    engine.getNeedsTracker().get(agentId)?.needs.find(({ id }) => id === needId)?.value ?? Number.NaN;
  return { calls, thirst: (id: string) => need(id, "thirst"), fatigue: (id: string) => need(id, "fatigue") };
}

describe("needs of agents that do not act", () => {
  const passed = 0.1 + TICKS * 0.02;

  it("grow as fast when the active ratio skips the agent", async () => {
    const active = await run([person("a"), person("b")]);
    const skipped = await run([person("a"), person("b")], { world: { defaultActiveTickRatio: 0 } });
    expect(active.calls).toEqual({ a: TICKS, b: TICKS });
    expect(skipped.calls).toEqual({});
    for (const id of ["a", "b"]) {
      expect(active.thirst(id)).toBeCloseTo(passed);
      expect(skipped.thirst(id)).toBe(active.thirst(id));
    }
  });

  it("grow while the agent is paused", async () => {
    const world = await run([person("paused")], {
      prepare: (engine) => engine.use({
        name: "commands", version: "1",
        async onWorldTick(tick) {
          if (tick === 1) engine.pauseAgent("paused");
        },
      }),
    });
    expect(world.thirst("paused")).toBeCloseTo(passed);
    expect(world.calls).toEqual({});
  });

  it("do not depend on the wait between ticks or on how slow the model is", async () => {
    const [fast, waiting, slow] = await Promise.all([
      run([person("a")]),
      run([person("a")], { world: { tickIntervalMs: 50 } }),
      run([person("a")], { answerMs: 20 }),
    ]);
    for (const world of [waiting, slow]) {
      expect(world.thirst("a")).toBe(fast.thirst("a"));
      expect(world.fatigue("a")).toBe(fast.fatigue("a"));
    }
  });
});

describe("the hourly quota", () => {
  it("renews for an agent that has used it up", async () => {
    const { calls } = await run([person("a", { schedule: { actionsPerHour: 2 } })], { world: { maxTicks: 63 } });
    expect(calls).toEqual({ a: 4 });
  });
});

describe("sleep", () => {
  const always = { activeFrom: 0, activeTo: 100, period: 100 };
  const never = { activeFrom: 90, activeTo: 100, period: 100 };
  const tired = 0.5 + TICKS * 0.01;

  it.each<[string, ActivitySchedule]>([
    ["its quota is used up", { sleepCycle: always, actionsPerHour: 1 }],
    ["it is in a cooldown", { sleepCycle: always, cooldownTicks: 50 }],
    ["the active ratio skips it", { sleepCycle: always, activeTickRatio: 0 }],
  ])("does not rest an agent that is awake and inactive because %s", async (_reason, schedule) => {
    const world = await run([person("a", { schedule })]);
    expect(world.calls["a"] ?? 0).toBeLessThan(TICKS);
    expect(world.fatigue("a")).toBeCloseTo(tired);
  });

  it("rests an agent in its sleep hours, also when the active ratio skips it", async () => {
    for (const world of [{}, { defaultActiveTickRatio: 0 }]) {
      const { calls, fatigue } = await run([person("a", { schedule: { sleepCycle: never } })], { world });
      expect(calls).toEqual({});
      expect(fatigue("a")).toBeCloseTo(tired - TICKS * 0.02);
    }
  });
});
