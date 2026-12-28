import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { InMemoryFederationTransport, JournalReader, ReplayMismatchError, WorldEngine } from "../../src/index.js";
import type { AgentTool, FederationTransport, WorldConfig } from "../../src/index.js";
import { ToolRunner } from "../../src/tools/ToolRunner.js";
import { RunJournal } from "../../src/journal/RunJournal.js";
import { RunReplay } from "../../src/journal/RunReplay.js";
import { entriesOf, happened, runElsewhere, ticksOf, useDirectory } from "./helpers.js";
import { createVillage, PEOPLE, type VillageOptions } from "./village.js";

const directory = useDirectory();
const runOf = (runId: string): string => join(directory(), runId);
const offline = { offline: true };

async function record(runId = "base", config: Partial<WorldConfig> = {}, options: VillageOptions = {}) {
  const village = createVillage({ journal: { directory: directory() }, runId, ...config }, options);
  await village.engine.start();
  return village;
}

const replayOf = (runId = "base", config: Partial<WorldConfig> = {}, options: VillageOptions = {}) =>
  createVillage({ replay: { from: runOf(runId) }, ...config }, { ...offline, ...options });

describe("a replay", () => {
  it("gives the same world at every tick, in another process and without any call outside", async () => {
    const recorded = await record();
    expect(recorded.outside.models).toBeGreaterThan(40);
    expect(recorded.outside.embeddings).toBeGreaterThan(20);
    expect(recorded.outside.calls.length).toBeGreaterThan(3);

    const outside = await runElsewhere({ replay: { from: runOf("base") }, journal: { directory: directory() }, runId: "again" }, offline);
    expect(outside).toEqual({ models: 0, embeddings: 0, calls: [] });
    const [before, after] = [await ticksOf(runOf("base")), await ticksOf(runOf("again"))];
    expect(before.map(({ tick }) => tick)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(after).toEqual(before);
    expect(new Set(before.map(({ agents }) => JSON.stringify(agents))).size).toBe(7);
    expect(happened(await entriesOf(runOf("again")))).toEqual(happened(await entriesOf(runOf("base"))));
    expect((await JournalReader.open(runOf("again"))).manifest.replayOf).toEqual({ runId: "base", untilTick: 6 });
  });

  it("gives the same event log every time, byte for byte", async () => {
    const recorded = await record();
    const logs: string[] = [];
    for (const maxConcurrentAgents of [1, 100]) {
      const { engine, economy, graphStore } = replayOf("base", { maxConcurrentAgents });
      await engine.start();
      logs.push(JSON.stringify(engine.getEventLog()));
      expect(PEOPLE.map((id) => economy.account(id))).toEqual(PEOPLE.map((id) => recorded.economy.account(id)));
      expect(await graphStore.getRelationships({ agentId: "ada" })).toEqual(await recorded.graphStore.getRelationships({ agentId: "ada" }));
    }
    expect(logs[1]).toBe(logs[0]);
    expect(logs[0]!.length).toBeGreaterThan(5000);
  });

  it("can end before the recording", async () => {
    await record();
    const { engine } = replayOf("base", { replay: { from: runOf("base"), untilTick: 2 } });
    await engine.start();
    expect(engine.getContext().tickCount).toBe(2);
    await expect(replayOf("base", { replay: { from: runOf("base"), untilTick: 7 } }).engine.start()).rejects.toThrow("complete ticks from 0 to 6");
  });

  it("repeats the errors of models and tools", async () => {
    const failing: AgentTool = { name: "ask_oracle", description: "", effect: "external", inputSchema: { type: "object" }, execute: async () => { throw new Error("The oracle sleeps."); } };
    const broken = { adapterFactory: () => ({ chat: failingChat, chatWithTools: failingChat }) };
    let calls = 0;
    const failingChat = async () => {
      if (++calls % 3 === 0) throw new Error("No answer from the model.");
      return { content: "", toolCalls: [{ id: "1", name: "ask_oracle", arguments: {} }] };
    };
    const world = (config: Partial<WorldConfig>) => {
      const engine = new WorldEngine({ worldId: "w", maxTicks: 2, maxConcurrentAgents: 1, llm: { baseURL: "http://unused.test", apiKey: "unused", model: "m" }, ...broken, ...config });
      return engine.use({ name: "oracle", version: "1", tools: [failing] }).addAgent({ id: "ada", role: "person", name: "Ada", iterationsPerTick: 2 });
    };
    await world({ journal: { directory: directory() }, runId: "broken" }).start();
    const made = calls;
    const again = world({ replay: { from: runOf("broken") } });
    await again.start();
    expect(calls).toBe(made);
    expect(JSON.stringify(await entriesOf(runOf("broken")))).toContain("The oracle sleeps.");
    expect(again.getStatus()).toBe("stopped");
  });

  it("gives the recorded result of a tool that does not say what it does, and does not run it", async () => {
    const execute = vi.fn(async () => "seen");
    const mystery = { name: "ask_oracle", description: "", inputSchema: { type: "object" }, execute } as AgentTool;
    const chat = async (messages: Array<{ role: string }>) => (messages.at(-1)!.role === "tool"
      ? { content: '{"actionType":"observe"}' }
      : { content: "", toolCalls: [{ id: "1", name: "ask_oracle", arguments: {} }] });
    const world = (config: Partial<WorldConfig>) => new WorldEngine({
      worldId: "w", maxTicks: 2, llm: { baseURL: "http://unused.test", apiKey: "unused", model: "m" }, adapterFactory: () => ({ chat, chatWithTools: chat }), ...config,
    }).use({ name: "mystery", version: "1", tools: [mystery] }).addAgent({ id: "ada", role: "person", name: "Ada" });
    await world({ journal: { directory: directory() }, runId: "mystery" }).start();
    expect(execute).toHaveBeenCalledTimes(2);
    await world({ replay: { from: runOf("mystery") } }).start();
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("has the interventions that were declared while the recorded run was going on", async () => {
    const recorded = createVillage({ journal: { directory: directory() }, runId: "base" });
    recorded.engine.on("tick", (tick) => {
      if (tick === 4) recorded.engine.intervene({ id: "rain", atTick: 5, publicEvent: { text: "It rains." } });
    });
    await recorded.engine.start();
    const { engine } = replayOf();
    await engine.start();
    expect(engine.getEventLog().filter(({ type }) => type === "intervention:applied").map(({ tick }) => tick)).toEqual([2, 3, 5]);
  });

  it("has the messages that came from other worlds, without reaching them", async () => {
    const node = { worldId: "village" } as NonNullable<WorldConfig["federation"]>["worldNode"];
    const transport = new InMemoryFederationTransport();
    const recorded = createVillage({ journal: { directory: directory() }, runId: "base", federation: { worldNode: node, transport, peers: ["city"] } });
    recorded.engine.on("tick", (tick) => {
      if (tick % 2 === 0) {
        void transport.publish({
          id: `letter-${tick}`, fromWorldId: "city", toWorldId: "village", fromAgentId: "zoe", toAgentId: "ada", channel: "sms",
          payload: { content: `letter ${tick}` }, sentAtTick: tick, sentAtRealTime: new Date().toISOString(),
        });
      }
    });
    await recorded.engine.start();
    const arrivals = (await entriesOf(runOf("base"))).filter(({ type }) => type === "arrival");
    expect(arrivals.map(({ tick }) => tick)).toEqual([3, 5]);

    const unreachable = new Proxy({} as FederationTransport, { get: () => () => { throw new Error("There is no network."); } });
    const again = createVillage({ replay: { from: runOf("base") }, journal: { directory: directory() }, runId: "again", federation: { worldNode: node, transport: unreachable, peers: ["city"] } }, offline);
    await again.engine.start();
    expect(await ticksOf(runOf("again"))).toEqual(await ticksOf(runOf("base")));
    expect(JSON.stringify(await entriesOf(runOf("again")))).toContain("letter 4");
  });

  it("has the tools of MCP servers without connecting to them", async () => {
    const journal = new RunJournal({ directory: directory() }, "mcp", "full", () => 0);
    await journal.open({ formatVersion: 2, runId: "mcp", worldId: "w", engineVersion: "", nodeVersion: "", startedAt: new Date().toISOString(), content: "full", config: {}, agents: [], plugins: [], notRecorded: [] });
    const search: AgentTool = { name: "search", description: "Searches", effect: "external", inputSchema: { type: "object" }, execute: async () => "live" };
    await new ToolRunner({}, undefined, journal).mcpTools("w", "ada", "web", async () => [search]);
    let tick = 0;
    Object.assign(journal, { currentTick: () => tick });
    tick = 1;
    journal.record("tick:start");
    journal.record("tick:end");
    await journal.close();
    const replay = await RunReplay.open({ from: runOf("mcp") });
    await replay.begin(0);
    const tools = await new ToolRunner({}, undefined, undefined, replay).mcpTools("w", "ada", "web", async () => { throw new Error("There is no network."); });
    expect(tools).toMatchObject([{ name: "search", description: "Searches", effect: "external" }]);
  });
});

describe("a world that is not the recorded one", () => {
  const mismatch = async (start: Promise<void>): Promise<ReplayMismatchError> => {
    const error: unknown = await start.then(() => undefined, (reason: unknown) => reason);
    expect(error).toBeInstanceOf(ReplayMismatchError);
    return error as ReplayMismatchError;
  };

  it("is told where a prompt has changed, and gets no recorded answer", async () => {
    await record();
    const { engine, outside } = replayOf("base", {}, { greeting: "Be cruel." });
    const error = await mismatch(engine.start());
    expect(error.tick).toBe(1);
    expect(PEOPLE).toContain(error.subject);
    expect(error.message).toMatch(/asked something else.*Recorded:.*Be kind.*Now:.*Be cruel/);
    expect(outside.models).toBe(0);
    expect(engine.getStatus()).toBe("stopped");
    expect(engine.getEventLog().at(-1)!.type).toBe("world:failed");
  });

  it("is told which intervention, setting, plugin or agent is different", async () => {
    await record();
    const other = replayOf();
    other.engine.intervene({ id: "flood", atTick: 2, entityState: { well: { quantity: 100 } } });
    expect((await mismatch(other.engine.start())).tick).toBe(2);
    await expect(replayOf("base", { worldId: "town" }).engine.start()).rejects.toThrow('is of world "village", and this world is "town"');
    const bare = new WorldEngine({ worldId: "village", llm: { baseURL: "http://unused.test", apiKey: "unused", model: "m" }, replay: { from: runOf("base") } });
    await expect(bare.start()).rejects.toThrow(/plugins that this world does not have: .*economy.*village-tools 1/);
    const more = replayOf();
    more.engine.addAgent({ id: "zoe", role: "person", name: "Zoe" });
    await expect(more.engine.start()).rejects.toThrow("had the agents ada, bruno, carla, dino, governor, and this world has");
  });

  it("is told which tool does not repeat itself", async () => {
    const chance: AgentTool = { name: "throw_dice", description: "Throws a dice", effect: "simulated-write", inputSchema: { type: "object" }, execute: async () => Math.random() };
    const chat = async (messages: Array<{ role: string }>) => (messages.at(-1)!.role === "tool"
      ? { content: '{"actionType":"observe"}' }
      : { content: "", toolCalls: [{ id: "1", name: "throw_dice", arguments: {} }] });
    const world = (config: Partial<WorldConfig>) => new WorldEngine({
      worldId: "w", maxTicks: 2, llm: { baseURL: "http://unused.test", apiKey: "unused", model: "m" }, adapterFactory: () => ({ chat, chatWithTools: chat }), ...config,
    }).use({ name: "dice", version: "1", tools: [chance] }).addAgent({ id: "ada", role: "person", name: "Ada" });
    await world({ journal: { directory: directory() }, runId: "dice" }).start();
    const error = await mismatch(world({ replay: { from: runOf("dice") } }).start());
    expect(error).toMatchObject({ tick: 1, subject: "ada" });
    expect(error.message).toContain('the tool "throw_dice" gives another result');
    expect(error.message).toContain("worldRandom()");
  });

  it("cannot write in the database of the recorded run", () => {
    const store = { scope: { worldId: "village", runId: "base" } } as unknown as NonNullable<WorldConfig["memoryStore"]>;
    return expect(replayOf("base", { memoryStore: store }).engine.start()).rejects.toThrow("Give WorldConfig.memoryStore a store in memory");
  });
});

describe("a run recorded without texts", () => {
  it("cannot be repeated, but tells what is known about it", async () => {
    await record("base", { journal: { directory: directory(), content: "none" } });
    await expect(replayOf().engine.start()).rejects.toThrow("recorded without texts and values, so it cannot be repeated");
    const ticks = await ticksOf(runOf("base"));
    expect(ticks).toHaveLength(7);
    expect(ticks[0]!.omitted).toContain("agent:state");
    expect(ticks[3]!.events.map(({ event }) => event)).toContain("intervention:applied");
    expect(ticks[3]!.ruleSets.at(-1)!.rules).toEqual(["one-bucket"]);
    expect(ticks.at(-1)!.events.filter(({ actionType }) => actionType).length).toBeGreaterThan(0);
    expect(readFileSync(join(runOf("base"), "journal.jsonl"), "utf8")).not.toContain("The river is dry");
  });
});
