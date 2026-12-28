import { beforeEach, describe, expect, it } from "vitest";
import type { GraphStore } from "../../src/types/GraphTypes.js";
import type { MemoryStore } from "../../src/types/MemoryTypes.js";
import type { PersistenceStore } from "../../src/types/PersistenceTypes.js";
import type { StoreScope } from "../../src/types/StoreScope.js";
import type { VectorStore } from "../../src/types/VectorTypes.js";

/** How to write one recognisable record of `maria` in a store, read all of hers, and delete them. */
interface Access<T> {
  write(store: T, text: string, worldId: string): Promise<void>;
  read(store: T, worldId: string): Promise<string[]>;
  clear(store: T, worldId: string): Promise<void>;
}

export const memoryAccess: Access<MemoryStore> = {
  write: (store, text) =>
    store.save({ id: "same-id", agentId: "maria", tick: 1, type: "action", content: text, timestamp: new Date(1000) }),
  read: async (store) => (await store.query({ agentId: "maria" })).map((entry) => entry.content),
  clear: (store) => store.clear("maria"),
};

export const graphAccess: Access<GraphStore> = {
  write: (store, text) => store.addRelationship({ from: "maria", to: "luca", type: text, strength: 0.5, since: 1 }),
  read: async (store) => (await store.getRelationships({ agentId: "maria" })).map((rel) => rel.type),
  clear: async (store) => {
    for (const { from, to, type } of await store.getRelationships({ agentId: "maria" })) await store.removeRelationship(from, to, type);
  },
};

export const vectorAccess: Access<VectorStore> = {
  write: (store, text) =>
    store.upsert({ id: "same-id", agentId: "maria", content: text, embedding: text === "run 2" ? [1, 0, 0] : [1, 1, 0], timestamp: new Date(1000) }),
  // The entry of run 2 is the closest one.
  read: async (store) => (await store.search({ agentId: "maria", embedding: [1, 0, 0] })).map((r) => r.entry.content),
  clear: (store) => store.clear("maria"),
};

export const persistenceAccess: Access<PersistenceStore> = {
  async write(store, text, worldId) {
    const record = { id: `id of ${worldId} ${text}`, agentId: "maria", worldId };
    await store.saveMemoryEntry({ ...record, tick: 1, type: "action", content: text, timestamp: new Date(1000) });
    await store.saveKnowledge({ ...record, summary: text, sourceMemoryIds: [], importance: 1, createdAt: new Date(1000) });
    await store.saveAgentConfig({
      id: "maria", worldId, config: { id: "maria", role: "person", name: text }, createdAt: new Date(1), updatedAt: new Date(1),
    });
  },
  async read(store, worldId) {
    const memories = await store.getMemoryEntries("maria", worldId);
    const knowledge = await store.getKnowledge("maria", worldId);
    const configs = await store.listAgentConfigs(worldId);
    expect(await store.countMemoryEntries("maria", worldId)).toBe(memories.length);
    expect([...knowledge, ...configs].every((record) => record.worldId === worldId)).toBe(true);
    expect(knowledge.map((k) => k.summary)).toEqual(memories.map((m) => m.content));
    return memories.map((m) => m.content);
  },
  async clear(store, worldId) {
    await store.deleteMemoryEntries((await store.getMemoryEntries("maria", worldId)).map((m) => m.id));
    await store.deleteKnowledge((await store.getKnowledge("maria", worldId)).map((k) => k.id));
  },
};

/** Worlds and runs that share a backend and the names of their agents. `create` returns an empty store. */
export function describeStoreIsolationContract<T>(
  name: string,
  create: () => Promise<{ scoped(scope: StoreScope): T }>,
  access: Access<T>,
): void {
  describe(`${name}: isolation contract`, () => {
    const scopes: Record<string, StoreScope> = {
      "run 1": { worldId: "village", runId: "1" },
      "run 2": { worldId: "village", runId: "2" },
      "the world without a run": { worldId: "village" },
      "another world": { worldId: "city", runId: "1" },
      "a world named like a run": { worldId: '["village","1"]' },
      "a world with a wildcard": { worldId: "vill*" },
    };
    let stores: Record<string, T>;

    beforeEach(async () => {
      const shared = await create();
      stores = Object.fromEntries(Object.entries(scopes).map(([key, scope]) => [key, shared.scoped(scope)]));
      for (const [key, store] of Object.entries(stores)) await access.write(store, key, scopes[key]!.worldId);
    });
    const readAll = async () => Object.fromEntries(await Promise.all(Object.entries(stores).map(
      async ([key, store]) => [key, await access.read(store, scopes[key]!.worldId)] as const)));
    const own = Object.fromEntries(Object.keys(scopes).map((key) => [key, [key]]));

    it("returns to each one only its own data", async () => {
      expect(await readAll()).toEqual(own);
    });

    it("deletes only the data of the one that asks", async () => {
      await access.clear(stores["run 1"]!, "village");
      expect(await readAll()).toEqual({ ...own, "run 1": [] });
    });
  });
}
