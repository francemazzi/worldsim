import type { StoreScope } from "../../types/StoreScope.js";
import type { WorldConfig } from "../../types/WorldTypes.js";

/** Refuses stores that hold the data of another world or run, and warns about data nobody separates. */
export function checkStoreScopes(config: WorldConfig, worldId: string): void {
  const stores = Object.entries({
    memoryStore: config.memoryStore,
    graphStore: config.graphStore,
    vectorStore: config.vectorStore,
    persistenceStore: config.persistenceStore,
  }).flatMap(([name, store]) =>
    (store && "scope" in store ? [{ name, scope: store.scope as StoreScope | undefined }] : []));

  const scoped = stores.filter((store) => store.scope);
  for (const { name, scope } of scoped) {
    if (scope!.worldId !== worldId) {
      throw new Error(`WorldConfig.${name} holds the data of world "${scope!.worldId}", but this world is "${worldId}".`);
    }
    if (scope!.runId !== scoped[0]!.scope!.runId) {
      throw new Error(`WorldConfig.${name} and WorldConfig.${scoped[0]!.name} hold the data of different runs.`);
    }
  }

  // Records in a persistence store always carry the id of their world.
  const shared = stores.filter((store) => !store.scope && (store.name !== "persistenceStore" || scoped.length > 0));
  if (shared.length > 0) {
    console.warn(
      `[WorldEngine] ${shared.map((store) => store.name).join(", ")} of world "${worldId}" has no scope: worlds and runs `
        + "that use the same database share its data. Pass store.scoped({ worldId, runId }) to keep them apart.",
    );
  }
}

/**
 * A repeated run writes its memories again, and expects to start without them. In a database it
 * needs a place of its own.
 */
export function checkReplayStores(config: WorldConfig, runId: string): void {
  for (const name of ["memoryStore", "graphStore", "vectorStore", "persistenceStore"] as const) {
    const store = config[name];
    if (!store || !("scope" in store)) continue;
    if ((store.scope as StoreScope | undefined)?.runId !== runId) {
      throw new Error(
        `A replay writes again what the recorded run wrote. Give WorldConfig.${name} a store in memory, or one with the scope of this run: `
          + `scoped({ worldId, runId: "${runId}" }).`,
      );
    }
  }
}
