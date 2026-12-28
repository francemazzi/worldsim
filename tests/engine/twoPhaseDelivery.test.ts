import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EconomyPlugin, FiniteResourcesPlugin, JournalReader, WorldEngine } from "../../src/index.js";
import type { AgentConfig, AgentTool, LLMAdapter, LLMResponse, WorldConfig } from "../../src/index.js";
import { TurnStage } from "../../src/engine/internal/TurnStage.js";
import { InMemoryGraphStore } from "../../src/stores/InMemoryGraphStore.js";

type Ask = Parameters<LLMAdapter["chat"]>[0];

const observe = { content: JSON.stringify({ actionType: "observe" }) };
const say = (content: string): LLMResponse => ({ content: JSON.stringify({ actionType: "speak", content }) });
const call = (name: string, input: object): LLMResponse => ({ content: "", toolCalls: [{ id: "1", name, arguments: input as Record<string, unknown> }] });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Each agent answers with `think`. The model of an agent has its ID as a name. */
function createWorld(
  ids: string[], think: (id: string, prompt: Ask) => LLMResponse | Promise<LLMResponse>,
  config: Partial<WorldConfig> = {}, agent: Partial<AgentConfig> = {},
): WorldEngine {
  const engine = new WorldEngine({
    worldId: "w", maxTicks: 3, llm: { baseURL: "http://unused.test", apiKey: "unused", model: "mock" },
    adapterFactory: ({ model }) => {
      const chat = async (messages: Ask) => think(model, messages);
      return { chat, chatWithTools: chat };
    },
    ...config,
  });
  for (const id of ids) engine.addAgent({ id, role: "person", name: id, iterationsPerTick: 1, alwaysThink: true, llm: { model: id }, ...agent });
  return engine;
}

const tickOf = (engine: WorldEngine): number => engine.getContext().tickCount;
const textOf = (messages: Ask): string => messages.map(({ content }) => content).join("\n");
const lines = (messages: Ask, part: string): string[] => textOf(messages).split("\n").filter((line) => line.includes(part));

describe("response times", () => {
  const ids = Array.from({ length: 12 }, (_, i) => `a${i}`);

  /** The answer depends on every word of the prompt, so that any difference grows. */
  async function outcome(mode: "legacy" | "perception", maxConcurrentAgents: number, delaySeed: number, governance: WorldConfig["governance"]) {
    const prompts: Record<string, string[]> = Object.fromEntries(ids.map((id) => [id, []]));
    // IDs contain the time of the computer.
    const plain = (text: string) => text.replace(/\b(stim|msg|topic)-\d+(-\d+)?…?/g, "$1").replace(/topic-[\d…]+/g, "topic");
    const graphStore = new InMemoryGraphStore();
    const resources = new FiniteResourcesPlugin();
    const economy = new EconomyPlugin({
      market: "market", resources,
      holders: { shop: { goods: { bread: 7 }, forSale: { bread: 7 } }, ...Object.fromEntries(ids.map((id) => [id, { money: 9 }])) },
    });
    let calls = 0;
    const engine = createWorld(ids, async (id, messages) => {
      const prompt = plain(textOf(messages));
      prompts[id]!.push(prompt);
      await pause(parseInt(createHash("md5").update(`${delaySeed}:${calls++}`).digest("hex").slice(0, 2), 16) % 5);
      const dice = parseInt(createHash("md5").update(prompt).digest("hex").slice(0, 6), 16);
      if (messages.at(-1)!.role !== "tool" && dice % 3 === 0) return call("buy_goods", { good: "bread", quantity: 1, seller: "shop" });
      if (messages.at(-1)!.role !== "tool" && dice % 3 === 1) return call("use_entity", { entityId: "well", verb: "drink" });
      return { content: JSON.stringify({ actionType: dice % 5 === 0 ? "observe" : "speak", content: `${id} says ${dice % 1000}`, stateUpdate: { mood: `mood ${dice % 100}`, energy: dice % 100 } }) };
    }, {
      maxTicks: 4, maxConcurrentAgents, graphStore, governance,
      ...(mode === "perception" ? { interaction: { mode, defaultSenses: [{ channel: "sound" as const, radiusKm: 0.08 }, { channel: "language" as const }] } } : {}),
    }, { iterationsPerTick: 2 });
    engine.use(resources).use(economy);
    engine.addEntity({ id: "market", kind: "object", state: { prices: { bread: 2 } } });
    engine.addEntity({ id: "well", kind: "object", state: { quantity: 9 }, affordances: [{ verb: "drink", consumes: 1 }] });
    ids.forEach((id, i) => engine.getLocationIndex().update(id, { latitude: 45 + i * 0.0003, longitude: 9 }));
    await engine.start();
    return {
      prompts,
      states: ids.map((id) => engine.getAgent(id)!.getInternalState()),
      accounts: ids.map((id) => economy.account(id)),
      well: resources.available("well"),
      relationships: (await Promise.all(ids.map((agentId) => graphStore.getRelationships({ agentId })))).flat()
        .map(({ from, to, type, strength }) => `${from} ${type} ${to} ${strength.toFixed(6)}`).sort(),
    };
  }

  it.each([
    ["legacy", undefined], ["perception", undefined], ["legacy", { mode: "enforce" as const }],
  ] as const)("change nothing, with any concurrency (%s, %o)", async (mode, governance) => {
    const expected = await outcome(mode, 1, 0, governance);
    const others = await Promise.all([8, 32, 100, 100].map((limit, i) => outcome(mode, limit, i + 1, governance)));
    for (const other of others) expect(other).toEqual(expected);
    // The world was not a quiet one.
    expect(expected.well).toBeLessThan(9);
    expect(expected.accounts.some(({ goods }) => (goods["bread"] ?? 0) > 0)).toBe(true);
    expect(expected.relationships.length).toBeGreaterThan(10);
  });
});

describe("delivery", () => {
  it.each([1, 3])("gives each message once, one tick later, with %i iterations per tick", async (iterationsPerTick) => {
    const heard: string[] = [];
    const ids = ["ada", "bruno", "carla"];
    const engine: WorldEngine = createWorld(ids, (id, messages) => {
      for (const line of lines(messages, "SAID")) heard.push(`${id}@${tickOf(engine)} ${/\[(\w+)\].*(SAID \w+)/.exec(line)!.slice(1).join(" ")}`);
      return tickOf(engine) === 1 ? say(`SAID ${id}`) : observe;
    }, { maxTicks: 3 }, { iterationsPerTick });
    await engine.start();
    const expected = ids.flatMap((id) => ids.filter((other) => other !== id)
      .flatMap((other) => Array.from({ length: iterationsPerTick }, () => `${id}@2 ${other} SAID ${other}`)));
    expect(heard.sort()).toEqual(expected.sort());
  });

  it("follows the same rule for speech, acts that are seen, private messages and calls", async () => {
    const noticed: string[] = [];
    const engine: WorldEngine = createWorld(["ada", "bruno"], (id, messages) => {
      if (id === "bruno") {
        for (const word of ["VOICE", "GESTURE", "SMS", "CALL"]) if (lines(messages, word).length > 0) noticed.push(`${word}@${tickOf(engine)}`);
        return observe;
      }
      if (messages.at(-1)!.role === "tool") return observe;
      const tick = tickOf(engine);
      if (tick === 1) return say("VOICE");
      if (tick === 3) return { content: JSON.stringify({ actionType: "interact", content: "GESTURE" }) };
      return tick === 5 ? call("send", { type: "sms", text: "SMS" }) : tick === 7 ? call("send", { type: "call_transcript", text: "CALL" }) : observe;
    }, {
      maxTicks: 9,
      interaction: { mode: "perception", defaultSenses: [{ channel: "sound", radiusKm: 1 }, { channel: "language" }, { channel: "sight", radiusKm: 1 }] },
    });
    const send: AgentTool = {
      name: "send", description: "", effect: "simulated-write", inputSchema: { type: "object" },
      execute: async (input) => {
        const { type, text } = input as { type: "sms" | "call_transcript"; text: string };
        engine.getMessageBus().publish({ id: text, from: "ada", to: "bruno", type, content: text, tick: tickOf(engine) });
        return "ok";
      },
    };
    engine.use({ name: "post", version: "1", tools: [send] });
    for (const id of ["ada", "bruno"]) engine.getLocationIndex().update(id, { latitude: 45, longitude: 9 });
    await engine.start();
    expect(noticed).toEqual(["VOICE@2", "GESTURE@4", "SMS@6", "CALL@8"]);
  });

  it("waits for an agent that is paused, or expires as declared", async () => {
    const run = async (messageRouting: WorldConfig["messageRouting"]) => {
      const heard: string[] = [];
      const expired: unknown[] = [];
      const engine: WorldEngine = createWorld(["ada", "bruno"], (id, messages) => {
        if (id === "bruno" && lines(messages, "SAID").length > 0) heard.push(`${lines(messages, "SAID").length}@${tickOf(engine)}`);
        return id === "ada" && tickOf(engine) === 2 && messages.at(-1)!.role !== "tool" ? call("tell", {}) : observe;
      }, { maxTicks: 8, messageRouting });
      engine.use({
        name: "tell", version: "1",
        tools: [{
          name: "tell", description: "", effect: "simulated-write", inputSchema: { type: "object" },
          execute: async () => {
            engine.getMessageBus().publish({ id: "m", from: "ada", to: "bruno", type: "speak", content: "SAID", tick: 2 });
            return "ok";
          },
        }],
      });
      engine.on("event", (event) => { if (event.type === "message:expired") expired.push([event.tick, (event.payload as { reason: string }).reason]); });
      engine.on("tick", (tick) => {
        if (tick === 1) engine.pauseAgent("bruno");
        if (tick === 6) engine.resumeAgent("bruno");
      });
      await engine.start();
      return { heard, expired };
    };
    expect(await run(undefined)).toEqual({ heard: ["1@6"], expired: [] });
    expect(await run({ speechTtlTicks: 2 })).toEqual({ heard: [], expired: [[5, "too_old"]] });
  });
});

describe("two agents that want the last unit", () => {
  const ids = ["ada", "bruno", "carla", "dino"];

  async function race(config: Partial<WorldConfig> = {}, priorities: Record<string, number> = {}) {
    const told: Record<string, string> = {};
    const engine = createWorld([], async (id, messages) => {
      const last = messages.at(-1)!;
      if (last.role !== "tool") {
        // The one that answers first has no advantage.
        await pause(id === "ada" ? 0 : 3);
        return call("use_entity", { entityId: "well", verb: "drink" });
      }
      told[id] = String(last.content);
      return observe;
    }, { maxTicks: 1, ...config });
    for (const id of ids) engine.addAgent({ id, role: "person", name: id, iterationsPerTick: 1, alwaysThink: true, llm: { model: id }, priority: priorities[id] });
    const resources = new FiniteResourcesPlugin();
    engine.use(resources);
    engine.addEntity({ id: "well", kind: "object", state: { quantity: 1 }, affordances: [{ verb: "drink", consumes: 1 }] });
    await engine.start();
    expect(resources.available("well")).toBe(0);
    expect(Object.keys(told).sort()).toEqual(ids);
    const winners = ids.filter((id) => !/respinta|Error|error/.test(told[id]!));
    expect(winners).toHaveLength(1);
    return { winner: winners[0]!, told, engine };
  }

  it.each(["observe", "enforce"] as const)("have one winner, and all are told (%s)", async (mode) => {
    const { winner, told, engine } = await race({ governance: { mode } });
    const losers = ids.filter((id) => id !== winner);
    for (const id of losers) expect(told[id]).toMatch(mode === "enforce" ? /respinta/ : /[Ee]rror/);
    if (mode === "enforce") {
      expect(engine.getEventLog().filter(({ type }) => type === "action:blocked").map(({ agentId }) => agentId).sort()).toEqual(losers);
    }
  });

  it("are ordered by the seed, and by their priority before that", async () => {
    const seeds = Array.from({ length: 12 }, (_, i) => `seed ${i}`);
    const winners = await Promise.all(seeds.map(async (seed) => (await race({ seed })).winner));
    expect(await Promise.all(seeds.map(async (seed) => (await race({ seed })).winner))).toEqual(winners);
    expect(new Set(winners).size).toBeGreaterThan(2);
    for (const seed of seeds.slice(0, 4)) expect((await race({ seed }, { carla: 1 })).winner).toBe("carla");
  });

  it("leave a trace of the order in the journal", async () => {
    const directory = mkdtempSync(join(tmpdir(), "worldsim-order-"));
    const { winner, engine } = await race({ journal: { directory } });
    const entries = [];
    for await (const entry of (await JournalReader.open(join(directory, engine.getRunId()))).entries()) entries.push(entry);
    const [first] = entries.filter(({ type }) => type === "world:order");
    expect(first!.facts).toMatchObject({ round: 1, agents: expect.arrayContaining(ids) });
    expect((first!.facts["agents"] as string[])[0]).toBe(winner);
  });
});

describe("TurnStage", () => {
  const agents = ["a", "b", "c", "d"].map((id) => ({ id }));

  it("lets nobody read while the world changes, and respects the limit", async () => {
    const stage = new TurnStage(2);
    const log: string[] = [];
    let thinking = 0;
    const results = await stage.run(1, agents, async ({ id }) => {
      for (const step of [1, 2]) {
        expect(++thinking).toBeLessThanOrEqual(2);
        await pause(1);
        log.push(`read ${step}`);
        thinking--;
        await stage.exclusive(id, async () => {
          expect(thinking).toBe(0);
          await pause(1);
          log.push(`write ${step}`);
        });
      }
      return id;
    });
    expect(results.map((result) => result.status === "fulfilled" && result.value)).toEqual(["a", "b", "c", "d"]);
    expect(log.map((entry, i) => [entry, i]).filter(([entry], i) => entry !== log[i - 1]).map(([entry]) => entry))
      .toEqual(["read 1", "write 1", "read 2", "write 2"]);
  });

  it("goes on when an agent fails, thinking or acting", async () => {
    const stage = new TurnStage(1);
    const results = await stage.run(1, agents, async ({ id }) => {
      if (id === "a") throw new Error("thinking");
      return stage.exclusive(id, async () => {
        if (id === "b") throw new Error("acting");
        // What it does inside is part of the same change.
        return stage.exclusive(id, async () => id);
      });
    });
    expect(results.map((result) => (result.status === "fulfilled" ? result.value : result.error.message))).toEqual(["thinking", "acting", "c", "d"]);
    // Outside a tick nobody has to wait.
    expect(await stage.exclusive("a", async () => "now")).toBe("now");
  });
});
