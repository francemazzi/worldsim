import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compileScenario, createExperiment, createScenario, createWorld } from "../../src/index.js";
import type { AgentMessage, CreateWorldOptions, LLMAdapterFactory, LLMResponse, ScenarioConfig, WorldChange, WorldEvent } from "../../src/index.js";
import { entriesOf, useDirectory } from "../replay/helpers.js";

const directory = useDirectory();
afterEach(() => { vi.unstubAllEnvs(); });

/** Answers depend on the prompt only, and every call is noted. */
function model(calls: string[] = []): LLMAdapterFactory {
  const chat = async (messages: AgentMessage[]): Promise<LLMResponse> => {
    const prompt = messages.map(({ content }) => content).join("\n");
    calls.push(prompt);
    return { content: JSON.stringify({ actionType: "speak", content: prompt.includes("the bridge is closed") ? "How do we cross?" : `So many words: ${prompt.length}.` }) };
  };
  return () => ({ chat, chatWithTools: chat });
}
const two: ScenarioConfig = {
  name: "two", agents: ["ada", "bruno"].map((id) => ({ id, name: id, role: "person", iterationsPerTick: 1, initiativeInterval: 1 })),
};
const create = (options: Partial<CreateWorldOptions> = {}, calls?: string[]) =>
  createWorld({ scenario: two, adapterFactory: model(calls), journal: directory(), ...options });
const told = (events: readonly WorldEvent[]) => events.map(({ type, tick, agentId, payload }) => ({ type, tick, agentId, payload }));

describe("createWorld", () => {
  it("gives the events of the same world built with the engine", async () => {
    const world = await create({ interaction: "simple" });
    await world.run(3);
    const { engine } = createScenario(compileScenario({ ...two, maxTicks: 3, interaction: { mode: "legacy" } }), { baseURL: "http://unused.invalid", apiKey: "unused", model: "custom" },
      { adapterFactory: model(), log: false, engine: { seed: "worldsim" } });
    await engine.start();
    const events = told(world.engine.getEventLog());
    expect(events.filter(({ type }) => type === "action:executed")).toHaveLength(6);
    expect(events).toEqual(told(engine.getEventLog()));
    await world.close();
  });

  it("runs that many more ticks at each call", async () => {
    const world = await create();
    const once = await create();
    await world.run(2);
    expect(world.tick).toBe(2);
    await world.run(3);
    expect(world.tick).toBe(5);
    await once.run(5);
    expect(told(world.engine.getEventLog())).toEqual(told(once.engine.getEventLog()));
    expect(() => world.fork()).not.toThrow();
    const running = world.run(1);
    expect(() => world.inject({ type: "announcement", text: "x" })).toThrow("Wait for run()");
    await expect(world.run(1)).rejects.toThrow("Wait for run()");
    await running;
    await expect(world.run(0)).rejects.toThrow("1 or more");
    await world.close();
    await expect(world.run(1)).rejects.toThrow("is over");
    await once.close();
  });

  it("forks without repeating calls, and compares", async () => {
    const calls: string[] = [];
    const world = await create({}, calls);
    await world.run(4);
    expect(calls).toHaveLength(8);
    const closed = world.fork().inject({ type: "announcement", text: "the bridge is closed" });
    const same = world.fork();
    expect(closed.tick).toBe(4);
    await Promise.all([world.run(2), closed.run(2), same.run(2)]);
    expect(calls).toHaveLength(8 + 3 * 4);
    expect([world.tick, closed.tick, same.tick]).toEqual([6, 6, 6]);
    const { runs, untilTick } = await world.compare(closed, same);
    expect(untilTick).toBe(6);
    expect(runs.map(({ divergence }) => divergence?.tick)).toEqual([undefined, 5, undefined]);

    // A fork of a fork has the past of both.
    const later = closed.fork();
    await Promise.all([closed.run(1), later.run(1)]);
    expect((await closed.compare(later)).runs[1]!.divergence).toBeUndefined();
    await Promise.all([world, closed, same, later].map((one) => one.close()));
  });

  it("draws the same population from the same seed", async () => {
    const people = async (seed: number, population = 100) => {
      const world = await create({ scenario: "agricultural-community", population, seed });
      await world.run(1);
      const { agents } = JSON.parse(readFileSync(`${world.journal}/manifest.json`, "utf8"));
      const events = told(world.engine.getEventLog());
      await world.close();
      return { agents, events };
    };
    const [first, again, other] = [await people(42), await people(42), await people(7)];
    expect(first.agents).toHaveLength(100);
    expect(new Set(first.agents.map(({ id }: { id: string }) => id)).size).toBe(100);
    expect(again).toEqual(first);
    expect(other.agents).not.toEqual(first.agents);
    const few = (await people(1, 5)).agents.map(({ id }: { id: string }) => id.split("-")[0]);
    expect(new Set(few)).toEqual(new Set(["farmer", "worker", "buyer", "resident"]));
  });

  it("multiplies a price, also twice and after a fork", async () => {
    const world = await create({ scenario: "agricultural-community", population: 5 });
    const shock: WorldChange = { type: "price-shock", resource: "fertilizer", multiplier: 2 };
    world.inject(shock);
    await world.run(1);
    const fork = world.fork().inject(shock).inject({ type: "price-shock", resource: "wheat", multiplier: 0.5 });
    await fork.run(1);
    const states = (await entriesOf(fork.journal)).filter(({ type, subject }) => type === "entity:state" && subject === "market");
    expect(JSON.stringify(states.at(-1)!.content)).toContain('"priceMultipliers":{"fertilizer":4,"wheat":0.5}');
    expect(() => world.inject({ type: "price-shock", resource: "gold", multiplier: 2 })).toThrow('"gold" has no price');
    expect(() => world.inject({ type: "price-shock", resource: "wheat", multiplier: 0 })).toThrow("positive");
    await Promise.all([world.close(), fork.close()]);
    const plain = await create();
    expect(() => plain.inject(shock)).toThrow("no market");
    await plain.close();
  });

  it("refuses what does not exist, also at compile time", async () => {
    // @ts-expect-error There is no such scenario.
    await expect(create({ scenario: "atlantis" })).rejects.toThrow('no scenario "atlantis"');
    // @ts-expect-error There is no such interaction.
    const options: Partial<CreateWorldOptions> = { interaction: "telepathy" };
    expect(options).toBeDefined();
    const world = await create();
    // @ts-expect-error There is no such change.
    expect(() => world.inject({ type: "earthquake" })).toThrow('no change of type "earthquake"');
    // @ts-expect-error The multiplier is missing.
    expect(() => world.inject({ type: "price-shock", resource: "x" })).toThrow();
    await world.close();
    await expect(create({ population: 3 })).rejects.toThrow("built-in");
    await expect(create({ scenario: "agricultural-community", population: 4 })).rejects.toThrow("from 5 to 1000");
    for (const key of ["OPENAI_API_KEY", "OPENROUTER_API_KEY"]) vi.stubEnv(key, "");
    await expect(createWorld({ scenario: two })).rejects.toThrow("No model");
  });
});

describe("createExperiment", () => {
  it("lives the past once, and gives each branch its replicas", async () => {
    const calls: string[] = [];
    const experiment = createExperiment({ plan: compileScenario({ ...two, maxTicks: 6 }), adapterFactory: model(calls), journal: directory(), seed: 1 });
    const { runs, comparison } = await experiment.run({
      forkAt: 4, replicas: 2, metrics: { people: ({ agents }) => Object.keys(agents).length },
      branches: { control: [], closed: [{ type: "announcement", text: "the bridge is closed" }] },
    });
    expect(calls).toHaveLength(4 * 2 + 4 * 2 * 2);
    expect(runs.map(({ branch, replica, error }) => [branch, replica, error])).toEqual([
      ["control", 1, undefined], ["control", 2, undefined], ["closed", 1, undefined], ["closed", 2, undefined],
    ]);
    expect(comparison!.runs.slice(2).map(({ divergence }) => divergence?.tick)).toEqual([5, 5]);
    expect(comparison!.groups["closed"]!["people"]).toMatchObject({ runs: 2, mean: 2 });
  });

  it("goes on when a branch fails", async () => {
    const experiment = createExperiment({ plan: compileScenario({ ...two, maxTicks: 3 }), adapterFactory: model(), journal: directory() });
    const { runs, comparison } = await experiment.run({
      replicas: 1, branches: { control: [], wrong: [{ type: "message", to: ["nobody"], text: "hello" }], other: [] },
    });
    expect(runs.map(({ error }) => error?.includes("nobody") ?? false)).toEqual([false, true, false]);
    expect(comparison!.runs).toHaveLength(2);
    await expect(experiment.run({ branches: { a: [] }, forkAt: 3 })).rejects.toThrow("from 0 to 2");
  });
});

describe("the example of the guide", () => {
  it("is the one in the repository, and runs", async () => {
    const code = readFileSync(new URL("../../examples/two-futures/index.mts", import.meta.url), "utf8");
    expect(readFileSync(new URL("../../docs/guide/getting-started.md", import.meta.url), "utf8")).toContain(code.trim());
    const server = createServer((req, res) => {
      req.resume().on("end", () => {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ id: "1", object: "chat.completion", created: 0, model: "m", choices: [{
          index: 0, finish_reason: "stop", message: { role: "assistant", content: '{"actionType":"speak","content":"Good morning."}' },
        }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
      });
    });
    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    vi.stubEnv("OPENAI_API_KEY", "test");
    vi.stubEnv("LLM_BASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await import("../../examples/two-futures/index.mjs");
    expect(log).toHaveBeenCalledWith("They part at tick", 4);
    log.mockRestore();
    await new Promise((resolve) => { server.close(resolve); });
  });
});
