import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { WorldConfig, WorldEngine } from "../../src/index.js";
import { entriesOf, happened, runElsewhere, ticksOf, useDirectory, withoutDates } from "./helpers.js";
import { createVillage, PEOPLE } from "./village.js";

const directory = useDirectory();
const runOf = (runId: string): string => join(directory(), runId);
const recording = (runId: string, config: Partial<WorldConfig> = {}) => createVillage({ journal: { directory: directory() }, runId, ...config });
const goingOn = (from: string, runId: string, config: Partial<WorldConfig> = {}) =>
  recording(runId, { replay: { from: runOf(from), then: "live" }, ...config });

describe("a world that goes on after an interruption", () => {
  it("ends like one that was never interrupted, also in another process", async () => {
    const whole = recording("whole", { maxTicks: 10 });
    await whole.engine.start();
    await recording("half", { maxTicks: 5 }).engine.start();
    const outside = await runElsewhere({ maxTicks: 10, journal: { directory: directory() }, runId: "resumed", replay: { from: runOf("half"), then: "live" } });

    expect(withoutDates(await ticksOf(runOf("resumed")))).toEqual(withoutDates(await ticksOf(runOf("whole"))));
    // Every prompt after the interruption too: it holds memories, plans, needs, rules and relationships.
    expect(happened(await entriesOf(runOf("resumed")))).toEqual(happened(await entriesOf(runOf("whole"))));
    const calls = (await entriesOf(runOf("whole"))).filter(({ type, tick }) => type === "model:call" && tick > 5);
    expect(outside.models).toBe(calls.length);
    expect(outside.calls.every(({ tick }) => tick > 5)).toBe(true);
  });

  it("goes on after stop(), as after an interruption", async () => {
    const whole = recording("whole", { maxTicks: 6 });
    const stopped = recording("stopped", { maxTicks: 6 });
    stopped.engine.on("tick", (tick) => { if (tick === 3) void stopped.engine.pause(); });
    await Promise.all([whole.engine.start(), stopped.engine.start()]);
    await stopped.engine.stop();
    await goingOn("stopped", "resumed", { maxTicks: 6 }).engine.start();
    expect(happened(await entriesOf(runOf("resumed")))).toEqual(happened(await entriesOf(runOf("whole"))));
  });

  it("has every part of the world again", async () => {
    await recording("half", { maxTicks: 4 }).engine.start();
    const whole = recording("whole", { maxTicks: 7 });
    const resumed = goingOn("half", "resumed", { maxTicks: 7 });
    await Promise.all([whole.engine.start(), resumed.engine.start()]);
    const parts = async ({ engine, economy, resources, memoryStore, graphStore }: typeof whole) => ({
      tick: engine.getContext().tickCount,
      started: engine.getStatus(),
      states: PEOPLE.map((id) => engine.getAgent(id)!.getInternalState()),
      needs: PEOPLE.map((id) => engine.getNeedsTracker().get(id)),
      places: PEOPLE.map((id) => engine.getLocationIndex().getLocation(id)),
      money: PEOPLE.map((id) => economy.account(id)),
      well: resources.available("well"),
      entities: engine.listEntities(),
      relationships: await Promise.all(PEOPLE.map((agentId) => graphStore.getRelationships({ agentId }))),
      memories: (await Promise.all(PEOPLE.map((id) => memoryStore.getRecent(id, 100)))).flat().map(({ tick, agentId, type, content }) => [tick, agentId, type, content]),
      tokens: PEOPLE.map((id) => ({ ...engine.getTokenUsage(id), totalLatencyMs: 0, lastLatencyMs: 0, maxLatencyMs: 0 })),
    });
    expect(withoutDates(await parts(resumed))).toEqual(withoutDates(await parts(whole)));
  });

  it("goes back to the last complete tick, wherever the process died, and calls nobody twice", async () => {
    const whole = recording("whole");
    await whole.engine.start();
    const text = readFileSync(join(runOf("whole"), "journal.jsonl"), "utf8");
    const [from, to] = [text.indexOf('"id":"3/world/tick:start'), text.indexOf('"id":"6/world/tick:start')];
    // A call that is not made again leaves a notice of its own.
    const outcome = async (runId: string) => withoutDates(await ticksOf(runOf(runId)))
      .map((tick) => ({ ...tick, events: tick.events.filter(({ event }) => event !== "tool:repeated") }));
    const expected = await outcome("whole");
    let notRepeated = 0;
    const cuts = Array.from({ length: 8 }, (_, i) => Math.floor(from + ((to - from) * (i + 0.5)) / 8));
    await Promise.all(cuts.map(async (cut, i) => {
      cpSync(runOf("whole"), runOf(`cut-${i}`), { recursive: true });
      writeFileSync(join(runOf(`cut-${i}`), "journal.jsonl"), text.slice(0, cut));
      const made = text.slice(0, text.lastIndexOf("\n", cut)).split("\n").map((line) => JSON.parse(line) as { type: string; tick: number; subject: string; facts: Record<string, unknown>; content: Record<string, unknown> })
        .filter(({ type, facts }) => type === "tool:call" && facts["effect"] === "external");
      const resumed = goingOn(`cut-${i}`, `resumed-${i}`);
      await resumed.engine.start();
      expect(await outcome(`resumed-${i}`)).toEqual(expected);
      const key = ({ tick, agentId, input }: { tick: number; agentId: string; input: unknown }): string => JSON.stringify([tick, agentId, input]);
      const before = new Set(made.map(({ tick, subject, content }) => key({ tick, agentId: subject, input: content["input"] })));
      expect(resumed.outside.calls.map(key).filter((call) => before.has(call))).toEqual([]);
      const last = made.at(-1)?.tick ?? 0;
      if (resumed.outside.calls.every(({ tick }) => tick > last) && last > 0) notRepeated++;
    }));
    expect(notRepeated).toBeGreaterThan(0);
  });

  it("goes on after a process that was killed", async () => {
    await recording("whole").engine.start();
    const killed = runElsewhere({ journal: { directory: directory() }, runId: "killed" }, { dieAtCall: 45 });
    await expect(killed).rejects.toMatchObject({ signal: "SIGKILL" });
    const complete = (await ticksOf(runOf("killed"))).at(-1)!.tick;
    expect(complete).toBeGreaterThan(0);
    expect(complete).toBeLessThan(6);
    await goingOn("killed", "resumed").engine.start();
    const states = async (runId: string) => withoutDates(await ticksOf(runOf(runId))).map(({ tick, agents, entities, relationships }) => ({ tick, agents, entities, relationships }));
    expect(await states("resumed")).toEqual(await states("whole"));
  });

  it("names what a plugin does not repeat, before anything new happens", async () => {
    const addWeather = (engine: WorldEngine) => engine.use({
      name: "weather", version: "1", onWorldTick: async () => { engine.getEntity("well")!.state!["rain"] = Math.random(); },
    });
    const first = recording("base", { maxTicks: 4 });
    addWeather(first.engine);
    await first.engine.start();
    const again = goingOn("base", "again");
    addWeather(again.engine);
    await expect(again.engine.start()).rejects.toThrow(/at tick 1, for "well": another "entity:state"/);
    expect(again.outside).toEqual({ models: 0, embeddings: 0, calls: [] });
  });

  it("refuses a recording of a format that it does not know, or with nothing in it", async () => {
    await recording("base", { maxTicks: 3 }).engine.start();
    const manifest = join(runOf("base"), "manifest.json");
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace('"formatVersion": 2', '"formatVersion": 1'));
    await expect(goingOn("base", "resumed").engine.start()).rejects.toThrow("has format 1, and this version reads format 2");
    await recording("empty", { maxTicks: 3 }).engine.start();
    writeFileSync(join(runOf("empty"), "journal.jsonl"), readFileSync(join(runOf("empty"), "journal.jsonl"), "utf8").split("\n").slice(0, 3).join("\n"));
    await expect(goingOn("empty", "again").engine.start()).rejects.toThrow("did not reach its first tick");
  });
});
