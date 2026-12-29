import { describe, expect, it } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import { InMemoryMemoryStore } from "../../src/stores/InMemoryMemoryStore.js";
import { InMemoryGraphStore } from "../../src/stores/InMemoryGraphStore.js";
import { PgPersistenceStore } from "../../src/stores/PgPersistenceStore.js";
import { viewOf } from "../../src/stores/scope.js";
import type { StoreScope } from "../../src/types/StoreScope.js";
import type { WorldConfig } from "../../src/types/WorldTypes.js";

/** In-memory stores that say what a store of a database says about its scope. */
class DatabaseMemory extends InMemoryMemoryStore { readonly scope: StoreScope | undefined = undefined; }
class DatabaseGraph extends InMemoryGraphStore { readonly scope: StoreScope | undefined = undefined; }

const world = (config: Partial<WorldConfig>) => new WorldEngine({
  worldId: "village", llm: { baseURL: "http://unused.test", apiKey: "test", model: "m" }, ...config,
});
/** What a user reads when the engine refuses the configuration. */
function refusal(config: Partial<WorldConfig>): string {
  try { world(config); } catch (error) { return (error as Error).message; }
  throw new Error("The engine accepted the stores.");
}

describe("the stores of a world", () => {
  it("must hold the data of that world", () => {
    const memoryStore = viewOf(new DatabaseMemory(), { worldId: "city" });
    expect(() => world({ memoryStore })).toThrow('memoryStore holds the data of world "city", but this world is "village"');
    expect(() => world({ memoryStore, worldId: "city" })).not.toThrow();
    expect(refusal({ memoryStore, worldId: undefined })).toContain('set WorldConfig.worldId to "city"');
  });

  it("must hold the data of the same run", () => {
    const memoryStore = viewOf(new DatabaseMemory(), { worldId: "village", runId: "1" });
    const graphOf = (runId?: string) => viewOf(new DatabaseGraph(), { worldId: "village", runId });
    expect(() => world({ memoryStore, graphStore: graphOf("2") })).toThrow("different runs");
    expect(() => world({ memoryStore, graphStore: graphOf() })).toThrow("different runs");
    expect(() => world({ memoryStore, graphStore: graphOf("1") })).not.toThrow();
  });

  it("may have no scope when they live in memory", () => {
    expect(() => world({ memoryStore: new InMemoryMemoryStore(), graphStore: new InMemoryGraphStore() })).not.toThrow();
  });

  it("are refused when they are databases without a scope, with the lines to write", () => {
    const message = refusal({ memoryStore: new DatabaseMemory(), graphStore: new DatabaseGraph() });
    expect(message).toContain("WorldConfig.memoryStore, WorldConfig.graphStore without a scope");
    expect(message).toContain('  memoryStore: memoryStore.scoped({ worldId: "village" }),\n  graphStore: graphStore.scoped({ worldId: "village" }),');
    expect(message).toContain("adoptUnscoped()");
    expect(message).not.toContain("my-world");
  });

  it("need a world with a name, because a random one would not find its data again", () => {
    const message = refusal({ worldId: undefined, memoryStore: new DatabaseMemory() });
    expect(message).toContain('  worldId: "my-world",');
    expect(message).toContain('memoryStore.scoped({ worldId: "my-world" })');
  });

  it("get the run of the others in the lines to write", () => {
    const memoryStore = viewOf(new DatabaseMemory(), { worldId: "village", runId: "1" });
    expect(refusal({ memoryStore, graphStore: new DatabaseGraph() })).toContain('graphStore.scoped({ worldId: "village", runId: "1" })');
  });

  it("may keep records in a persistence store without a scope, unless the others belong to a run", async () => {
    const persistenceStore = new PgPersistenceStore("postgres://unused.test/none");
    const memoryOf = (runId?: string) => viewOf(new DatabaseMemory(), { worldId: "village", runId });
    expect(() => world({ persistenceStore })).not.toThrow();
    expect(() => world({ persistenceStore, memoryStore: memoryOf() })).not.toThrow();
    const message = refusal({ persistenceStore, memoryStore: memoryOf("1") });
    expect(message).toContain('persistenceStore: persistenceStore.scoped({ worldId: "village", runId: "1" })');
    expect(message).not.toContain("adoptUnscoped()");
  });

  it("cannot narrow a scope to another one", () => {
    const view = viewOf(new DatabaseMemory(), { worldId: "village" });
    expect(() => viewOf(view, { worldId: "city" })).toThrow("already limited");
  });
});
