import { describe, expect, it } from "vitest";
import { InMemoryGraphStore } from "../../src/stores/InMemoryGraphStore.js";
import { InMemoryMemoryStore } from "../../src/stores/InMemoryMemoryStore.js";
import { scopedPersistence } from "../../src/stores/ScopedPersistenceStore.js";
import type { PersistenceStore } from "../../src/types/PersistenceTypes.js";
import type { StoreScope } from "../../src/types/StoreScope.js";
import { describeMemoryStoreContract } from "../contracts/memoryStoreContract.js";
import { describePersistenceStoreContract } from "../contracts/persistenceStoreContract.js";
import {
  describeStoreIsolationContract, graphAccess, memoryAccess, persistenceAccess,
} from "../contracts/storeIsolationContract.js";
import { describeVectorStoreContract } from "../contracts/vectorStoreContract.js";
import { InMemoryPersistenceStore } from "../helpers/InMemoryPersistenceStore.js";
import { InMemoryVectorStore } from "../helpers/InMemoryVectorStore.js";

// The databases go through the same contracts in tests/integration/stores.
describeMemoryStoreContract("InMemoryMemoryStore", async () => new InMemoryMemoryStore());
describeVectorStoreContract("InMemoryVectorStore (test helper)", async () => new InMemoryVectorStore());
describePersistenceStoreContract("InMemoryPersistenceStore (test helper)", async () => new InMemoryPersistenceStore());

const persistence = new InMemoryPersistenceStore();
describeStoreIsolationContract("InMemoryMemoryStore", async () => new InMemoryMemoryStore(), memoryAccess);
describeStoreIsolationContract("InMemoryGraphStore", async () => new InMemoryGraphStore(), graphAccess);
describeStoreIsolationContract("scopedPersistence", async () => {
  const store = new InMemoryPersistenceStore();
  return { scoped: (scope: StoreScope): PersistenceStore => scopedPersistence(store, scope) };
}, persistenceAccess);

describe("scopedPersistence", () => {
  it("refuses the records and the questions of another world", async () => {
    const village = scopedPersistence<PersistenceStore>(persistence, { worldId: "village", runId: "1" });
    const entry = { id: "m", agentId: "ada", tick: 1, type: "action" as const, content: "x", timestamp: new Date(1) };
    await expect(village.saveMemoryEntry({ ...entry, worldId: "city" })).rejects.toThrow('not of "city"');
    await expect(village.saveMemoryEntries([{ ...entry, worldId: "city" }])).rejects.toThrow('not of "city"');
    await expect(village.getKnowledge("ada", "city")).rejects.toThrow('not of "city"');
  });

  it("does not mistake an agent for a world of the same name", async () => {
    const village = scopedPersistence<PersistenceStore>(persistence, { worldId: "ada", runId: "1" });
    await village.saveMemoryEntry({ id: "a", worldId: "ada", agentId: "ada", tick: 1, type: "action", content: "ada", timestamp: new Date(1) });
    expect(await village.getMemoryEntries("ada", "ada")).toMatchObject([{ agentId: "ada", content: "ada" }]);
  });
});
