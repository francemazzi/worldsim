import { describe, expect, it, vi } from "vitest";
import { PersonAgent } from "../../src/agents/PersonAgent.js";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import {
  RELATIONSHIP_EVIDENCE, migrateExposureTrust, recordRelationshipEvidence,
} from "../../src/graph/relationshipEvidence.js";
import type { LLMAdapterFactory } from "../../src/llm/LLMAdapterPool.js";
import { MessageBus } from "../../src/messaging/MessageBus.js";
import { InMemoryGraphStore } from "../../src/stores/InMemoryGraphStore.js";
import type { AgentMessage } from "../../src/types/AgentTypes.js";
import type { Relationship } from "../../src/types/GraphTypes.js";

const SILENT = { actionType: "observe", content: "ok" };
const say = (content: string, target?: string) => ({ actionType: "speak", content, ...(target ? { target } : {}) });
type Speaker = { says?: (turn: number) => object; languages?: string[]; at?: number };

/** Runs a world of scripted agents and returns what each feels about the others. */
async function live(agents: Record<string, Speaker>, options: { ticks: number; perception?: boolean }) {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const graphStore = new InMemoryGraphStore();
  const turns: Record<string, number> = {};
  const adapterFactory: LLMAdapterFactory = () => {
    const chat = async (messages: AgentMessage[]) => {
      const id = /Name: (\w+)/.exec(messages.map((message) => message.content).join("\n"))?.[1];
      if (!id) return { content: "[]" };
      turns[id] = (turns[id] ?? 0) + 1;
      return { content: JSON.stringify(agents[id]!.says?.(turns[id]!) ?? SILENT) };
    };
    return { chat, chatWithTools: chat };
  };
  const engine = new WorldEngine({
    worldId: "w", maxTicks: options.ticks, tickIntervalMs: 0, maxConcurrentAgents: 1, graphStore, adapterFactory,
    llm: { baseURL: "http://localhost", apiKey: "test", model: "test" },
    ...(options.perception ? { interaction: { mode: "perception" as const, disableBroadcastFallback: true } } : {}),
  });
  for (const [id, { languages, at = 9 }] of Object.entries(agents)) {
    engine.addAgent({
      id, role: "person", name: id, alwaysThink: true, iterationsPerTick: 1,
      senses: [{ channel: "sound", radiusKm: 0.05 }, { channel: "language", ...(languages ? { languages } : {}) }],
      profile: { name: id, personality: ["calm"], goals: [], location: { current: { latitude: 45, longitude: at } } },
    });
  }
  await engine.start();
  vi.restoreAllMocks();
  return async (from: string, to: string, type: string) =>
    (await graphStore.getRelationship(from, to, type))?.strength ?? 0;
}

describe.each([["perception", true], ["legacy", false]])("twenty sentences never answered, in %s mode", (_mode, perception) => {
  it("raise familiarity and leave trust as it was", async () => {
    const strength = await live(
      { ada: { says: (turn) => say(`sentence ${turn}`) }, bruno: {} }, { ticks: 21, perception });
    expect(await strength("bruno", "ada", "knows")).toBeGreaterThan(0.9);
    expect(await strength("bruno", "ada", "trusts")).toBe(0);
    expect(await strength("ada", "bruno", "knows")).toBe(0);
  });
});

describe("an answer", () => {
  it("raises the trust of who gets it, and of nobody else", async () => {
    const strength = await live({
      ada: { says: (turn) => (turn === 1 ? say("shall we share the water?", "bruno") : SILENT) },
      bruno: { says: (turn) => (turn === 2 ? say("yes, gladly", "ada") : SILENT) },
      carla: {},
    }, { ticks: 4, perception: true });
    // One step each, less the same decay.
    expect(await strength("ada", "bruno", "trusts")).toBeGreaterThan(0.05);
    expect(await strength("ada", "bruno", "trusts")).toBeLessThanOrEqual(RELATIONSHIP_EVIDENCE.answered.change);
    expect(await strength("ada", "bruno", "trusts")).toBe(await strength("ada", "bruno", "knows"));
    expect(await strength("bruno", "ada", "trusts")).toBe(0);
    expect(await strength("carla", "bruno", "trusts")).toBe(0);
    expect(await strength("carla", "bruno", "knows")).toBeGreaterThan(0);
  });

  it("in legacy mode is addressed to the agent by who heard it", async () => {
    const graphStore = new InMemoryGraphStore();
    const bus = new MessageBus();
    const chat = vi.fn().mockResolvedValue({ content: JSON.stringify(say("shall we share the water?")) });
    const ada = new PersonAgent({ id: "ada-1", name: "Ada", role: "person", iterationsPerTick: 1, alwaysThink: true },
      { chat, chatWithTools: chat }, bus, { graphStore });
    ada.start();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const turn = async (tick: number) => {
      bus.newTick(tick);
      return () => ada.tick({ worldId: "w", tickCount: tick, startedAt: new Date(0), metadata: {} }, { getRulesForScope: () => [] } as never);
    };
    await (await turn(1))();
    const [question] = bus.getAllMessagesForTick(1);
    const act = await turn(2);
    const speak = (from: string, target: string | undefined, heard: string[]) => bus.publish({
      id: `m-${from}`, from, to: "*", type: "speak", tick: 2, content: JSON.stringify(say("yes", target)),
      metadata: { observedMessageIds: heard },
    });
    speak("answers", "ada", [question!.id]);
    speak("talks-to-another", "carla", [question!.id]);
    speak("talks-to-all", undefined, [question!.id]);
    speak("did-not-hear", "ada", ["another-message"]);
    await act();
    vi.restoreAllMocks();
    const relationships = await graphStore.getRelationships({ agentId: "ada-1" });
    expect(relationships.filter((r) => r.type === "trusts").map((r) => [r.to, r.strength])).toEqual([["answers", 0.1]]);
    expect(relationships.filter((r) => r.type === "knows")).toHaveLength(4);
  });
});

describe("speech that does not get through", () => {
  it("changes nothing when it is too far, or in an unknown language", async () => {
    const strength = await live({
      ada: { languages: ["de"], says: () => say("die Ernte ist gut") },
      near: { languages: ["it"] },
      far: { languages: ["de"], at: 10 },
      friend: { languages: ["de"] },
    }, { ticks: 4, perception: true });
    expect(await strength("friend", "ada", "knows")).toBeGreaterThan(0);
    for (const listener of ["near", "far"]) {
      for (const type of ["knows", "trusts"]) expect(await strength(listener, "ada", type)).toBe(0);
    }
  });
});

describe.each([["one by one", false], ["in a batch", true]])("evidence written %s", (_name, batch) => {
  class BatchStore extends InMemoryGraphStore {
    async upsertRelationshipBatch(upserts: { from: string; to: string; type: string; strengthIncrement: number; tick: number }[]) {
      for (const { from, to, type, strengthIncrement, tick } of upserts) {
        const existing = await this.getRelationship(from, to, type);
        await this.addRelationship({
          ...(existing ?? { from, to, type, since: tick }),
          strength: Math.min(1, (existing?.strength ?? 0) + strengthIncrement), lastInteraction: tick,
        });
      }
    }
  }
  const create = () => (batch ? new BatchStore() : new InMemoryGraphStore());
  const ada = { from: "bruno", to: "ada", tick: 5 };

  it("lowers trust for a contradicted claim, and leaves familiarity and agreement", async () => {
    const store = create();
    for (const type of ["knows", "trusts", "agrees"]) {
      await store.addRelationship({ from: "bruno", to: "ada", type, strength: 0.5, since: 0 });
    }
    await recordRelationshipEvidence(store, [{ ...ada, kind: "contradicted" }]);
    const strengths = (await store.getRelationships({ agentId: "bruno" })).map((r) => [r.type, r.strength]);
    expect(Object.fromEntries(strengths)).toEqual({ knows: 0.5, trusts: 0.3, agrees: 0.5 });
  });

  it("keeps agreement apart from trust", async () => {
    const store = create();
    await recordRelationshipEvidence(store, [{ ...ada, kind: "agreed" }, { ...ada, kind: "disagreed" }, { ...ada, kind: "confirmed" }]);
    expect(await store.getRelationship("bruno", "ada", "agrees")).toMatchObject({ strength: 0 });
    expect(await store.getRelationship("bruno", "ada", "trusts")).toMatchObject({ strength: 0.1, since: 5, lastInteraction: 5 });
  });

  it("never goes below zero, invents distrust, or concerns oneself", async () => {
    const store = create();
    await recordRelationshipEvidence(store, [{ ...ada, kind: "contradicted" }, { ...ada, to: "bruno", kind: "heard" }]);
    expect(await store.getRelationships({ agentId: "bruno" })).toEqual([]);
    await store.addRelationship({ from: "bruno", to: "ada", type: "trusts", strength: 0.1, since: 0 });
    await recordRelationshipEvidence(store, [{ ...ada, kind: "contradicted" }]);
    expect((await store.getRelationship("bruno", "ada", "trusts"))!.strength).toBe(0);
  });
});

describe("migrateExposureTrust", () => {
  const edge = (from: string, to: string, type: string, strength: number, extra: Partial<Relationship> = {}): Relationship =>
    ({ from, to, type, strength, since: 0, lastInteraction: 9, ...extra });

  it("lowers the trust that grew by exposure, once, without losing anything", async () => {
    const store = new InMemoryGraphStore();
    await store.addRelationship(edge("ada", "bruno", "trusts", 0.9, { metadata: { note: "kept" } }));
    await store.addRelationship(edge("ada", "carla", "trusts", 0.05));
    await store.addRelationship(edge("ada", "bruno", "knows", 1));
    await store.addRelationship(edge("bruno", "ada", "trusts", 0.7));
    const { lastInteraction: _never, ...configured } = edge("ada", "dora", "trusts", 0.8);
    await store.addRelationship(configured);

    expect(await migrateExposureTrust(store, ["ada"])).toHaveLength(2);
    const after = await store.getRelationships({ agentId: "ada" });
    expect(after).toHaveLength(5);
    expect(after).toEqual(expect.arrayContaining([
      edge("ada", "bruno", "trusts", 0.1, { metadata: { note: "kept", strengthFromExposure: 0.9 } }),
      edge("ada", "carla", "trusts", 0.05, { metadata: { strengthFromExposure: 0.05 } }),
      edge("ada", "bruno", "knows", 1),
      edge("bruno", "ada", "trusts", 0.7),
      configured,
    ]));

    await recordRelationshipEvidence(store, [{ from: "ada", to: "bruno", kind: "answered", tick: 10 }]);
    expect(await migrateExposureTrust(store, ["ada"])).toEqual([]);
    expect((await store.getRelationship("ada", "bruno", "trusts"))!.strength).toBeCloseTo(0.2);
  });
});
