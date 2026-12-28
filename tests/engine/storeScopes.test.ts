import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import { InMemoryMemoryStore } from "../../src/stores/InMemoryMemoryStore.js";
import { InMemoryGraphStore } from "../../src/stores/InMemoryGraphStore.js";
import { viewOf } from "../../src/stores/scope.js";
import type { StoreScope } from "../../src/types/StoreScope.js";
import type { WorldConfig } from "../../src/types/WorldTypes.js";

/** In-memory stores that say what a store of a database says about its scope. */
class DatabaseMemory extends InMemoryMemoryStore { readonly scope: StoreScope | undefined = undefined; }
class DatabaseGraph extends InMemoryGraphStore { readonly scope: StoreScope | undefined = undefined; }

const world = (config: Partial<WorldConfig>) => new WorldEngine({
  worldId: "village", llm: { baseURL: "http://unused.test", apiKey: "test", model: "m" }, ...config,
});
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("the stores of a world", () => {
  it("must hold the data of that world", () => {
    const memoryStore = viewOf(new DatabaseMemory(), { worldId: "city" });
    expect(() => world({ memoryStore })).toThrow('memoryStore holds the data of world "city", but this world is "village"');
    expect(() => world({ memoryStore, worldId: "city" })).not.toThrow();
  });

  it("must hold the data of the same run", () => {
    const memoryStore = viewOf(new DatabaseMemory(), { worldId: "village", runId: "1" });
    const graphOf = (runId?: string) => viewOf(new DatabaseGraph(), { worldId: "village", runId });
    expect(() => world({ memoryStore, graphStore: graphOf("2") })).toThrow("different runs");
    expect(() => world({ memoryStore, graphStore: graphOf() })).toThrow("different runs");
    expect(() => world({ memoryStore, graphStore: graphOf("1") })).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it("are reported when a database is shared, but not when they live in memory", () => {
    world({ memoryStore: new InMemoryMemoryStore() });
    expect(warn).not.toHaveBeenCalled();
    world({ memoryStore: new DatabaseMemory(), graphStore: new DatabaseGraph() });
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("memoryStore, graphStore"));
  });

  it("cannot narrow a scope to another one", () => {
    const view = viewOf(new DatabaseMemory(), { worldId: "village" });
    expect(() => viewOf(view, { worldId: "city" })).toThrow("already limited");
  });
});
