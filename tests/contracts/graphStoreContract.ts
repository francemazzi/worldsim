import { beforeEach, describe, expect, it } from "vitest";
import type { GraphStore, Relationship } from "../../src/types/GraphTypes.js";

function rel(to: string, strength: number, overrides: Partial<Relationship> = {}): Relationship {
  return { from: "a", to, type: "knows", strength, since: 0, ...overrides };
}

/** What every GraphStore must do. `create` returns an empty store. */
export function describeGraphStoreContract(name: string, create: () => Promise<GraphStore>): void {
  describe(`${name}: GraphStore contract`, () => {
    let store: GraphStore;

    beforeEach(async () => {
      store = await create();
    });

    async function contacts(limit?: number, agentId = "a"): Promise<string[]> {
      const rels = await store.getRelationships({ agentId, ...(limit != null ? { limit } : {}) });
      return rels.map((r) => `${r.from}>${r.to}:${r.type}`);
    }

    it("ranks by strength before it applies the limit", async () => {
      await store.addRelationship(rel("b", 0.1));
      await store.addRelationship(rel("c", 0.9));
      expect(await contacts(1)).toEqual(["a>c:knows"]);
      expect(await contacts()).toEqual(["a>c:knows", "a>b:knows"]);
    });

    it("applies the filters before the limit", async () => {
      await store.addRelationship(rel("b", 0.9, { type: "trusts" }));
      await store.addRelationship(rel("c", 0.5));
      await store.addRelationship(rel("d", 0.1));
      const found = await store.getRelationships({
        agentId: "a", relationshipTypes: ["knows"], minStrength: 0.3, limit: 2,
      });
      expect(found.map((r) => r.to)).toEqual(["c"]);
    });

    it("orders equal strengths the same way whatever the insertion order", async () => {
      const rels = [rel("c", 0.5), rel("b", 0.5, { type: "trusts" }), rel("b", 0.5), rel("a", 0.5, { from: "z" })];
      const expected = ["a>b:knows", "a>b:trusts", "a>c:knows", "z>a:knows"];
      for (const r of rels) await store.addRelationship(r);
      expect(await contacts()).toEqual(expected);

      store = await create();
      for (const r of [...rels].reverse()) await store.addRelationship(r);
      expect(await contacts()).toEqual(expected);
    });

    it("returns what was stored, and null for what was not", async () => {
      const stored = rel("b", 0.7, { since: 3, lastInteraction: 5, metadata: { met: "at the well" } });
      await store.addRelationship(stored);
      await store.addRelationship(rel("a", 0.4, { from: "c", type: "trusts" }));
      expect(await store.getRelationship("a", "b", "knows")).toEqual(stored);
      expect(await store.getRelationship("b", "a", "knows")).toBeNull();
      expect(await store.getRelationship("a", "b", "trusts")).toBeNull();
      expect((await store.getConnectedAgents("a")).sort()).toEqual(["b", "c"]);
    });

    it("finds a relationship from both ends after updates, and from neither after removal", async () => {
      await store.addRelationship(rel("b", 0.2));
      await store.updateRelationship("a", "b", "knows", { strength: 0.7, lastInteraction: 4, lastDecay: 6 });
      for (const agentId of ["a", "b"]) {
        const [found] = await store.getRelationships({ agentId });
        expect(found).toMatchObject({ from: "a", to: "b", strength: 0.7, lastInteraction: 4, lastDecay: 6 });
      }
      await store.removeRelationship("a", "b", "knows");
      expect(await contacts()).toEqual([]);
      expect(await contacts(undefined, "b")).toEqual([]);
      expect(await store.getConnectedAgents("b")).toEqual([]);
    });

    it("finds what a batch upsert creates and changes", async () => {
      if (!store.upsertRelationshipBatch) return;
      const upsert = { from: "a", type: "knows", strengthIncrement: 0.2, tick: 1 };
      await store.upsertRelationshipBatch([{ ...upsert, to: "b" }, { ...upsert, to: "c" }]);
      await store.upsertRelationshipBatch([{ ...upsert, to: "c", tick: 2 }]);
      expect(await contacts(1)).toEqual(["a>c:knows"]);
      expect(await contacts(undefined, "b")).toEqual(["a>b:knows"]);
      expect((await store.getRelationship("a", "c", "knows"))!.strength).toBeCloseTo(0.4, 10);
    });
  });
}
