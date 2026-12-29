import type { StoreScope } from "../../types/StoreScope.js";
import type { WorldConfig } from "../../types/WorldTypes.js";

/** Refuses stores that hold the data of another world or run, and databases that do not say whose data they hold. */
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
      throw new Error(`WorldConfig.${name} holds the data of world "${scope!.worldId}", but ${
        config.worldId === undefined
          ? `this world has no name: set WorldConfig.worldId to "${scope!.worldId}".`
          : `this world is "${worldId}".`}`);
    }
    if (scope!.runId !== scoped[0]!.scope!.runId) {
      throw new Error(`WorldConfig.${name} and WorldConfig.${scoped[0]!.name} hold the data of different runs.`);
    }
  }

  const runId = scoped[0]?.scope!.runId ?? (config.replay ? config.runId : undefined);
  // Records in a persistence store always carry the id of their world, but not the one of their run.
  const shared = stores.filter((store) => !store.scope && (store.name !== "persistenceStore" || runId !== undefined));
  if (shared.length > 0) throw new Error(explainMissingScope(shared.map(({ name }) => name), config.worldId, runId));
}

function explainMissingScope(names: string[], worldId: string | undefined, runId: string | undefined): string {
  const scope = `{ worldId: ${JSON.stringify(worldId ?? "my-world")}${runId === undefined ? "" : `, runId: ${JSON.stringify(runId)}`} }`;
  return [
    `${names.map((name) => `WorldConfig.${name}`).join(", ")} without a scope: ${
      runId === undefined ? "worlds" : "worlds or runs"} that use the same database would share their data. Write:`,
    ...(worldId === undefined ? ['  worldId: "my-world", // the same name every time, or the world does not find its data again'] : []),
    ...names.map((name) => `  ${name}: ${name}.scoped(${scope}),`),
    ...(names.some((name) => name !== "persistenceStore")
      ? ["The world does not find data saved without a scope until you move them with adoptUnscoped()."] : []),
    "See https://francemazzi.github.io/worldsim/persistence#several-worlds-or-runs-on-one-database",
  ].join("\n");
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
