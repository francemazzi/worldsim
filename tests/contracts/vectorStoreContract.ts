import { beforeEach, describe, expect, it } from "vitest";
import type { VectorEntry, VectorStore } from "../../src/types/VectorTypes.js";

function entry(id: string, embedding: number[], overrides: Partial<VectorEntry> = {}): VectorEntry {
  return { id, agentId: "ada", content: id, embedding, timestamp: new Date(1000), ...overrides };
}

/** What every VectorStore must do, with 3 dimensions. `create` returns an empty store. */
export function describeVectorStoreContract(name: string, create: () => Promise<VectorStore>): void {
  describe(`${name}: VectorStore contract`, () => {
    let store: VectorStore;
    const search = async (query: Partial<Parameters<VectorStore["search"]>[0]> = {}) =>
      (await store.search({ agentId: "ada", embedding: [1, 0, 0], ...query })).map((r) => r.entry.id);

    beforeEach(async () => {
      store = await create();
    });

    it("ranks by cosine similarity and applies topK and minScore", async () => {
      await store.upsertBatch([entry("far", [0.1, 1, 0]), entry("near", [2, 0.1, 0]), entry("middle", [1, 1, 0])]);
      expect(await search()).toEqual(["near", "middle", "far"]);
      expect(await search({ topK: 1 })).toEqual(["near"]);
      expect(await search({ minScore: 0.5 })).toEqual(["near", "middle"]);
      const [nearest] = await store.search({ agentId: "ada", embedding: [2, 0.1, 0], topK: 1 });
      expect(nearest!.score).toBeCloseTo(1, 5);
    });

    it("returns the content, the metadata and the memory it comes from", async () => {
      await store.upsert(entry("a", [1, 0, 0], { metadata: { place: "well" }, memoryEntryId: "m1" }));
      const [found] = await store.search({ agentId: "ada", embedding: [1, 0, 0] });
      expect(found!.entry).toMatchObject({
        id: "a", agentId: "ada", content: "a", metadata: { place: "well" }, memoryEntryId: "m1", timestamp: new Date(1000),
      });
    });

    it("applies the metadata filter before topK", async () => {
      await store.upsertBatch([
        entry("near", [1, 0, 0], { metadata: { place: "bar", floor: 1 } }),
        entry("well", [1, 1, 0], { metadata: { place: "well", floor: 1 } }),
        entry("none", [1, 1, 1]),
      ]);
      expect(await search({ filter: { place: "well" }, topK: 1 })).toEqual(["well"]);
      expect(await search({ filter: { place: "well", floor: 2 } })).toEqual([]);
    });

    it("replaces an entry with the same id", async () => {
      await store.upsert(entry("a", [0, 1, 0]));
      await store.upsert(entry("a", [1, 0, 0], { content: "new" }));
      const found = await store.search({ agentId: "ada", embedding: [1, 0, 0] });
      expect(found.map((r) => r.entry.content)).toEqual(["new"]);
    });

    it("keeps the agents apart in search, delete and clear", async () => {
      await store.upsertBatch([entry("a", [0, 1, 0]), entry("a2", [0, 1, 1]), entry("b", [1, 0, 0], { agentId: "bob" })]);
      expect(await search()).not.toContain("b");
      await store.delete("ada", ["a", "b"]);
      expect(await search()).toEqual(["a2"]);
      expect(await search({ agentId: "bob" })).toEqual(["b"]);
      await store.clear("ada");
      expect(await search()).toEqual([]);
      expect(await search({ agentId: "bob" })).toEqual(["b"]);
    });
  });
}
