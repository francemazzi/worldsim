import { describe, expect, it, vi } from "vitest";
import { MessageRouter } from "../../src/agents/internal/MessageRouter.js";
import { promptsFor } from "../../src/prompts/index.js";
import { buildPerceptsPrompt } from "../../src/agents/ProfilePromptBuilder.js";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import { LocationIndex } from "../../src/location/LocationIndex.js";
import { MessageBus } from "../../src/messaging/MessageBus.js";
import { AttentionPolicy } from "../../src/perception/AttentionPolicy.js";
import { PerceptionEngine } from "../../src/perception/PerceptionEngine.js";
import { StimulusBus } from "../../src/perception/StimulusBus.js";
import { createVenueLineOfSightFilter } from "../../src/perception/VenueLineOfSightProvider.js";
import { gatherPercepts } from "../../src/plugins/gatherPercepts.js";
import type { AgentMessage } from "../../src/types/AgentTypes.js";
import type { MessageDeliveryReceipt } from "../../src/messaging/Message.js";
import type { Percept } from "../../src/types/PerceptionTypes.js";
import type { WorldSimPlugin } from "../../src/types/PluginTypes.js";
import type { PerceptionChannel, Stimulus } from "../../src/types/StimulusTypes.js";

/** mulberry32: small, seeded and good enough to draw test worlds. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CHANNELS = ["sound", "sight", "smell", "signal", "event"] as const;

function drawWorld(seed: number, spreadKm: number, cellSizeKm: number) {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const place = () => ({
    latitude: 45 + (next() * spreadKm) / 111,
    longitude: 9 + (next() * spreadKm) / 111,
    label: pick(["kitchen", "office", "corridor"]),
  });
  const locations = new LocationIndex(cellSizeKm);
  const entities = new Map(Array.from({ length: 5 }, (_, i) => [`entity-${i}`, place()]));
  const engine = new PerceptionEngine({
    locationIndex: locations,
    resolveEntityPosition: (id) => entities.get(id),
  });
  if (next() < 0.5) engine.addFilter(createVenueLineOfSightFilter(locations, ["corridor"]));

  const senses = () => [
    ...CHANNELS.filter(() => next() < 0.7).map((channel) => ({
      channel,
      ...(next() < 0.9 ? { radiusKm: next() < 0.05 ? spreadKm * 2 : 0.01 + next() * 0.1 } : {}),
      ...(next() < 0.3 ? { perceptionFloor: next() * 0.5 } : {}),
      ...(next() < 0.3 ? { sensitivity: 0.5 + next() } : {}),
    })),
    { channel: "language" as const, languages: [pick(["it", "de"])] },
  ];
  const agents = Array.from({ length: 40 }, (_, i) => `agent-${i}`);
  for (const id of agents) {
    if (next() < 0.95) locations.update(id, place());
    engine.registerAgent(id, senses());
  }
  for (const id of entities.keys()) engine.registerEntity(id, senses());

  const stimulus = (i: number): Stimulus => {
    const channel: PerceptionChannel = pick(CHANNELS);
    return {
      id: `s-${i}`,
      kind: channel === "sound" ? "speech" : channel,
      channel,
      source: next() < 0.8 ? { kind: "agent", id: pick(agents) } : { kind: "entity", id: pick([...entities.keys()]) },
      tick: 1,
      intensity: next(),
      payload: { text: `words ${i}` },
      metadata: { language: pick(["it", "de"]) },
      ...(next() < 0.5 ? { rangeKm: next() * 0.2 } : {}),
    };
  };
  const moveSome = () => {
    for (const id of agents) if (next() < 0.1) locations.update(id, place());
  };
  return { engine, stimulus, moveSome };
}

describe("one stimulus against the whole tick", () => {
  it.each([
    ...[1, 2, 3, 4, 5].map((seed) => ({ seed, world: "dense", spreadKm: 0.05 })),
    ...[6, 7, 8, 9, 10].map((seed) => ({ seed, world: "sparse", spreadKm: 2 })),
  ])("gives what perceiveAll gives, $world world $seed", ({ seed, spreadKm }) => {
    const { engine, stimulus, moveSome } = drawWorld(seed, spreadKm, 0.05);
    // A single cell holds this world, so every perceiver is evaluated.
    const fullScan = drawWorld(seed, spreadKm, 1e6);
    const policy = new AttentionPolicy();
    const prompt = (percept: Percept, agentId: string) => buildPerceptsPrompt(policy.rank([percept], {
      agentId, currentTick: 1,
      agentState: { mood: "", energy: 100, goals: [], beliefs: {}, knowledge: {}, custom: {} },
    }), promptsFor("en"), undefined);

    let received = 0;
    for (let i = 0; i < 40; i++) {
      const stim = stimulus(i);
      const alone = new StimulusBus();
      alone.newTick(1);
      alone.publish(stim);
      const reference = [...engine.perceiveAll(alone, 1)].map(([id, [percept]]) => [id, percept!] as const);
      const result = [...engine.perceiveStimulus(stim)];

      expect(result).toEqual(reference);
      expect(result.map(([id, p]) => prompt(p, id))).toEqual(reference.map(([id, p]) => prompt(p, id)));
      received += result.length;
      fullScan.engine.recordReception(fullScan.stimulus(i));
      moveSome();
      fullScan.moveSome();
      expect(engine.getReceptionStats()).toEqual(fullScan.engine.getReceptionStats());
    }
    expect(received).toBeGreaterThan(0);
  });
});

describe("the percepts of one agent", () => {
  it.each([11, 12, 13])("are the ones recorded for it, also while the tick goes on, world %i", (seed) => {
    const { engine, stimulus, moveSome } = drawWorld(seed, 0.05, 0.05);
    const bus = new StimulusBus();
    bus.newTick(1);
    bus.setPublishListener((stim) => engine.recordReception(stim));
    const expected = new Map<string, Percept[]>();
    for (let i = 0; i < 40; i++) {
      const stim = stimulus(i);
      bus.publish(stim);
      moveSome();
      for (const [id, percept] of engine.perceiveStimulus(stim)) expected.set(id, [...expected.get(id) ?? [], percept]);
      if (i % 7 === 0 || i === 39) {
        for (const id of engine.getPerceiverIds()) expect(engine.perceiveFor(id, bus, 1)).toEqual(expected.get(id) ?? []);
      }
    }
    expect(expected.size).toBeGreaterThan(0);
  });

  it("do not cost more when others receive more: 100 utterances are read once, and not once for each of 500 agents", () => {
    const engine = new PerceptionEngine({ defaultSenses: [{ channel: "sound" }] });
    for (let i = 0; i < 500; i++) engine.registerAgent(`listener-${i}`);
    const bus = new StimulusBus();
    bus.newTick(1);
    bus.setPublishListener((stim) => engine.recordReception(stim));
    for (let i = 0; i < 100; i++) {
      bus.publish({ id: `s-${i}`, kind: "speech", channel: "sound", source: { kind: "agent", id: "speaker" }, tick: 1, intensity: 1, payload: "ciao", position: { latitude: 0, longitude: 0 } });
    }
    const reads = vi.spyOn(engine["receipts"], "get");
    for (const id of engine.getPerceiverIds()) engine.perceiveFor(id, bus, 1);
    expect(reads).toHaveBeenCalledTimes(100);
  });
});

describe("cost of an utterance", () => {
  it("evaluates each listener once: 500 listeners and 100 utterances are 50,000 evaluations", async () => {
    const engine = new PerceptionEngine({ defaultSenses: [{ channel: "sound" }] });
    for (let i = 0; i < 500; i++) engine.registerAgent(`listener-${i}`);
    const stimulusBus = new StimulusBus();
    stimulusBus.newTick(1);
    stimulusBus.setPublishListener((stim) => engine.recordReception(stim));
    const bus = new MessageBus();
    bus.newTick(1);
    const router = new MessageRouter(bus, { stimulusBus, perceptionEngine: engine });
    for (let i = 0; i < 100; i++) {
      await router.publish("speaker", { agentId: "speaker", actionType: "speak", payload: "ciao", tick: 1 }, 1, false);
    }
    const { received, drops } = engine.getReceptionStats();
    expect(received + Object.values(drops).reduce((sum, n) => sum + n, 0)).toBe(50_000);
    expect(bus.getMessages("listener-499", 1)).toHaveLength(100);
  });
});

describe("delivery in a running world", () => {
  const TICKS = 3;

  /** Eight agents in two groups out of earshot. All speak at every tick, with fixed texts. */
  async function run(maxConcurrentAgents: number, latencyMs: (agent: number) => number, plugin?: WorldSimPlugin) {
    const routed: MessageDeliveryReceipt[] = [];
    const prompts: string[] = [];
    const engine: WorldEngine = new WorldEngine({
      worldId: "w", maxTicks: TICKS, tickIntervalMs: 0, maxConcurrentAgents,
      llm: { baseURL: "http://localhost", apiKey: "test", model: "world" },
      adapterFactory: ({ model }) => {
        const chat = async (messages: AgentMessage[]) => {
          const tick = engine.getContext().tickCount;
          prompts.push(messages.map((m) => m.content).join("\n"));
          await new Promise((resolve) => setTimeout(resolve, latencyMs(Number(model))));
          return { content: JSON.stringify({ actionType: "speak", content: `${model} at ${tick}` }) };
        };
        return { chat, chatWithTools: chat };
      },
      interaction: {
        mode: "perception", disableBroadcastFallback: true,
        defaultSenses: [{ channel: "sound", radiusKm: 0.05 }, { channel: "language" }],
      },
    });
    engine.use({ name: "routes", version: "1.0.0", onMessageRouted: async (receipt) => { routed.push(receipt); } });
    if (plugin) engine.use(plugin);
    for (let i = 0; i < 8; i++) {
      engine.addAgent({
        id: `agent-${i}`, role: "person", name: `agent-${i}`, alwaysThink: true, llm: { model: String(i) },
        profile: { name: `agent-${i}`, personality: [], goals: [], location: { current: { latitude: 45 + (i % 2), longitude: 9 } } },
      });
    }
    await engine.start();
    return {
      prompts,
      routes: routed.map(({ from, tick, recipients }) => `${tick} ${from} -> ${String(recipients)}`).sort(),
    };
  }

  it("reaches the same recipients at any concurrency and latency", async () => {
    const [sequential, eight, all] = await Promise.all([
      run(1, () => 0),
      run(8, (agent) => agent * 2),
      run(32, (agent) => (7 - agent) * 2),
    ]);
    expect(sequential!.routes).toHaveLength(8 * TICKS);
    expect(eight!.routes).toEqual(sequential!.routes);
    expect(all!.routes).toEqual(sequential!.routes);
  });

  it("runs the delivery hook once for each recipient and stimulus", async () => {
    const calls: string[] = [];
    await run(8, () => 0, {
      name: "count", version: "1.0.0",
      async onPerceptDelivered(agentId, percepts) {
        expect(percepts).toHaveLength(1);
        calls.push(`${agentId} ${percepts[0]!.stimulus.id}`);
        return percepts;
      },
    });
    expect(calls).toHaveLength(8 * 3 * TICKS);
    expect(new Set(calls).size).toBe(calls.length);
  });

  it("gives a plugin adapted with gatherPercepts the whole group, without changing who hears", async () => {
    class LoudestOnly implements WorldSimPlugin {
      readonly name = "loudest";
      readonly version = "1.0.0";
      readonly #limit = 1;
      sizes: number[] = [];
      async onPerceptDelivered(_agentId: string, percepts: Percept[]) {
        this.sizes.push(percepts.length);
        return percepts.slice(0, this.#limit);
      }
    }
    const plugin = new LoudestOnly();
    const plain = await run(1, () => 0);
    const { routes, prompts } = await run(1, () => 0, gatherPercepts(plugin));
    expect(Math.max(...plugin.sizes)).toBeGreaterThan(1);
    expect(routes).toEqual(plain.routes);
    expect(Math.max(...prompts.map((text) => text.split("[stimulus: ").length - 1))).toBe(1);
  });
});
