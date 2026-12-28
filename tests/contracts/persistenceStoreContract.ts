import { beforeEach, describe, expect, it } from "vitest";
import type { PersistenceStore } from "../../src/types/PersistenceTypes.js";
import type { AgentInternalState } from "../../src/types/AgentTypes.js";
import type { MemoryEntry } from "../../src/types/MemoryTypes.js";

const at = (seconds: number) => new Date(seconds * 1000);
const state = (energy: number): AgentInternalState => ({ mood: "calm", energy, goals: [], beliefs: {}, knowledge: {}, custom: {} });

function memory(id: string, tick: number, over: Partial<MemoryEntry & { worldId: string }> = {}): MemoryEntry & { worldId: string } {
  return { id, agentId: "ada", worldId: "w", tick, type: "action", content: id, timestamp: at(tick), ...over };
}

/** What every PersistenceStore must do. `create` returns an empty store. */
export function describePersistenceStoreContract(name: string, create: () => Promise<PersistenceStore>): void {
  describe(`${name}: PersistenceStore contract`, () => {
    let store: PersistenceStore;
    const memories = async (options?: Parameters<PersistenceStore["getMemoryEntries"]>[2], worldId = "w") =>
      (await store.getMemoryEntries("ada", worldId, options)).map((m) => m.id);

    beforeEach(async () => {
      store = await create();
    });

    it("keeps one configuration for each agent and world", async () => {
      const config = (worldId: string, role: string) =>
        ({ id: "ada", worldId, config: { id: "ada", role: "person" as const, name: role }, createdAt: at(1), updatedAt: at(2) });
      await store.saveAgentConfig(config("w", "Farmer"));
      await store.saveAgentConfig(config("other", "Mayor"));
      await store.saveAgentConfig(config("w", "Teacher"));
      expect((await store.getAgentConfig("ada", "w"))!.config.name).toBe("Teacher");
      expect(await store.listAgentConfigs("w")).toHaveLength(1);
      expect(await store.getAgentConfig("bob", "w")).toBeNull();
    });

    it("filters memories and pages through them, the latest first", async () => {
      await store.saveMemoryEntry(memory("m1", 1));
      await store.saveMemoryEntries([memory("m2", 2, { type: "reflection" }), memory("m3", 3), memory("m4", 4)]);
      await store.saveMemoryEntry(memory("elsewhere", 5, { worldId: "other" }));
      expect(await memories()).toEqual(["m4", "m3", "m2", "m1"]);
      expect(await memories({ types: ["reflection"] })).toEqual(["m2"]);
      expect(await memories({ since: at(2), before: at(4) })).toEqual(["m3", "m2"]);
      expect(await memories({ beforeTick: 3 })).toEqual(["m2", "m1"]);
      expect(await memories({ beforeTick: 2.5 })).toEqual(["m2", "m1"]);
      expect(await memories({ beforeTick: -1 })).toEqual([]);
      expect(await memories({ limit: 2 })).toEqual(["m4", "m3"]);
      expect(await memories({ limit: 2, offset: 1 })).toEqual(["m3", "m2"]);
      expect(await memories({ offset: 3 })).toEqual(["m1"]);
      expect(await store.countMemoryEntries("ada", "w")).toBe(4);
      await store.deleteMemoryEntries(["m4", "m1"]);
      expect(await memories()).toEqual(["m3", "m2"]);
      expect(await memories({}, "other")).toEqual(["elsewhere"]);
    });

    it("returns the history of a state from the last tick", async () => {
      for (const tick of [2, 1, 3]) {
        await store.saveStateSnapshot({ id: `s${tick}`, agentId: "ada", worldId: "w", tick, state: state(tick), timestamp: at(tick) });
      }
      expect((await store.getLatestState("ada", "w"))!.state).toEqual(state(3));
      expect((await store.getStateHistory("ada", "w", 2)).map((s) => s.tick)).toEqual([3, 2]);
      expect(await store.getLatestState("ada", "other")).toBeNull();
    });

    it("finds the conversations of an agent on both sides", async () => {
      const said = (id: string, tick: number, fromAgentId: string, toAgentId: string) =>
        store.saveConversation({ id, worldId: "w", tick, fromAgentId, toAgentId, content: id, timestamp: at(tick) });
      await said("c1", 1, "ada", "bob");
      await said("c2", 2, "bob", "ada");
      await said("c3", 3, "bob", "eve");
      const ids = async (options?: Parameters<PersistenceStore["getConversations"]>[1]) =>
        (await store.getConversations("w", options)).map((c) => c.id);
      expect(await ids()).toEqual(["c3", "c2", "c1"]);
      expect(await ids({ agentId: "ada" })).toEqual(["c2", "c1"]);
      expect(await ids({ sinceTick: 2, limit: 1 })).toEqual(["c3"]);
      expect(await store.getConversations("other")).toEqual([]);
    });

    it("returns knowledge by importance", async () => {
      const learnt = (id: string, importance: number, worldId = "w") => store.saveKnowledge({
        id, agentId: "ada", worldId, summary: id, sourceMemoryIds: ["m1"], importance, category: "facts", createdAt: at(1),
      });
      await learnt("minor", 0.25);
      await learnt("major", 0.75);
      await learnt("elsewhere", 1, "other");
      expect((await store.getKnowledge("ada", "w")).map((k) => k.id)).toEqual(["major", "minor"]);
      expect((await store.getKnowledge("ada", "w"))[0]).toMatchObject({ importance: 0.75, sourceMemoryIds: ["m1"] });
      await store.deleteKnowledge(["major"]);
      expect((await store.getKnowledge("ada", "w")).map((k) => k.id)).toEqual(["minor"]);
    });
  });
}
