import { beforeEach, describe, expect, it } from "vitest";
import type { MemoryEntry, MemoryStore } from "../../src/types/MemoryTypes.js";

function entry(id: string, tick: number, overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  return { id, agentId: "ada", tick, type: "action", content: `did ${id}`, timestamp: new Date(tick * 1000), ...overrides };
}

/** What every MemoryStore must do. `create` returns an empty store. */
export function describeMemoryStoreContract(name: string, create: () => Promise<MemoryStore>): void {
  describe(`${name}: MemoryStore contract`, () => {
    let store: MemoryStore;
    const ids = (entries: MemoryEntry[]) => entries.map((e) => e.id);

    beforeEach(async () => {
      store = await create();
    });

    it("returns the latest entries first, whatever the order they were saved in", async () => {
      await store.saveBatch([entry("b", 2), entry("c", 3)]);
      await store.save(entry("a", 1));
      expect(ids(await store.getRecent("ada", 2))).toEqual(["c", "b"]);
      expect(ids(await store.getRecent("ada", 10))).toEqual(["c", "b", "a"]);
    });

    it("returns what was saved", async () => {
      const saved = entry("a", 1, { importance: 0.7, metadata: { place: "well", people: ["bob"] } });
      await store.save(saved);
      expect(await store.getRecent("ada", 1)).toEqual([saved]);
    });

    it("filters by type, tick and words before it applies the limit", async () => {
      await store.saveBatch([
        entry("old", 1, { content: "The WELL is dry" }),
        entry("well", 5, { content: "The WELL is full" }),
        entry("seen", 6, { type: "observation", content: "a well" }),
        entry("other", 7),
      ]);
      expect(ids(await store.query({ agentId: "ada", types: ["observation"] }))).toEqual(["seen"]);
      expect(ids(await store.query({ agentId: "ada", since: 5 }))).toEqual(["other", "seen", "well"]);
      expect(ids(await store.query({ agentId: "ada", types: ["action"], since: 5, search: "well", limit: 1 }))).toEqual(["well"]);
    });

    it("keeps the agents apart, also when one is cleared", async () => {
      await store.saveBatch([entry("a", 1), entry("b", 2, { agentId: "bob" })]);
      await store.clear("ada");
      expect(await store.getRecent("ada", 10)).toEqual([]);
      expect(ids(await store.getRecent("bob", 10))).toEqual(["b"]);
    });

    it("accepts an empty batch", async () => {
      await store.saveBatch([]);
      expect(await store.getRecent("ada", 10)).toEqual([]);
    });
  });
}
