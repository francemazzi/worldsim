import { afterEach, describe, expect, it } from "vitest";
import { Neo4jGraphStore } from "../../../src/stores/Neo4jGraphStore.js";
import { PgPersistenceStore } from "../../../src/stores/PgPersistenceStore.js";
import { PgVectorStore } from "../../../src/stores/PgVectorStore.js";
import { RedisMemoryStore } from "../../../src/stores/RedisMemoryStore.js";
import { describeGraphStoreContract } from "../../contracts/graphStoreContract.js";
import { describeMemoryStoreContract } from "../../contracts/memoryStoreContract.js";
import { describePersistenceStoreContract } from "../../contracts/persistenceStoreContract.js";
import {
  describeStoreIsolationContract, graphAccess, memoryAccess, persistenceAccess, vectorAccess,
} from "../../contracts/storeIsolationContract.js";
import { describeVectorStoreContract } from "../../contracts/vectorStoreContract.js";
import { emptyNeo4j, emptyPostgres, emptyRedis, NEO4J, POSTGRES_URL, REDIS_URL } from "./testDatabases.js";

const opened: { disconnect(): Promise<void> }[] = [];
function open<T extends { disconnect(): Promise<void> }>(store: T): T {
  opened.push(store);
  return store;
}
afterEach(async () => {
  await Promise.all(opened.splice(0).map((store) => store.disconnect()));
});

async function redisStore(): Promise<RedisMemoryStore> {
  await emptyRedis();
  return open(new RedisMemoryStore(REDIS_URL));
}
async function neo4jStore(): Promise<Neo4jGraphStore> {
  await emptyNeo4j();
  return open(new Neo4jGraphStore(...NEO4J));
}
async function vectorStore(): Promise<PgVectorStore> {
  await emptyPostgres();
  const store = open(new PgVectorStore({ connectionString: POSTGRES_URL, dimensions: 3 }));
  await store.createTable();
  return store;
}
async function createPersistence(): Promise<PgPersistenceStore> {
  const store = open(new PgPersistenceStore(POSTGRES_URL));
  await store.createTables();
  return store;
}
async function persistenceStore(): Promise<PgPersistenceStore> {
  await emptyPostgres();
  return createPersistence();
}
const run1 = { worldId: "village", runId: "1" };

describeMemoryStoreContract("RedisMemoryStore", redisStore);
describeGraphStoreContract("Neo4jGraphStore", neo4jStore);
describeVectorStoreContract("PgVectorStore", vectorStore);
describePersistenceStoreContract("PgPersistenceStore", persistenceStore);

// A view does everything the store does.
describeMemoryStoreContract("a view of RedisMemoryStore", async () => (await redisStore()).scoped(run1));
describeGraphStoreContract("a view of Neo4jGraphStore", async () => (await neo4jStore()).scoped(run1));
describeVectorStoreContract("a view of PgVectorStore", async () => (await vectorStore()).scoped(run1));

describeStoreIsolationContract("RedisMemoryStore", redisStore, memoryAccess);
describeStoreIsolationContract("Neo4jGraphStore", neo4jStore, graphAccess);
describeStoreIsolationContract("PgVectorStore", vectorStore, vectorAccess);
describeStoreIsolationContract("PgPersistenceStore", persistenceStore, persistenceAccess);

describe.each([
  ["RedisMemoryStore", redisStore, memoryAccess],
  ["Neo4jGraphStore", neo4jStore, graphAccess],
  ["PgVectorStore", vectorStore, vectorAccess],
] as const)("%s: data without a scope", (_name, create, access) => {
  // Each row pairs a store with its own access, which the types cannot follow here.
  const { write, read } = access as typeof memoryAccess;
  const setUp = async () => {
    const store = await create();
    await write(store as never, "legacy", "village");
    return { store, view: store.scoped(run1) };
  };

  it("is not returned to a run, and is listed", async () => {
    const { store, view } = await setUp();
    expect(await read(view as never, "village")).toEqual([]);
    expect((await store.listUnscoped()).find((data) => data.agentId === "maria")).toEqual({ agentId: "maria", records: 1 });
  });

  it("moves into a run only on request, for the agents named", async () => {
    const { store, view } = await setUp();
    await view.adoptUnscoped(["nobody"]);
    expect(await read(view as never, "village")).toEqual([]);
    await view.adoptUnscoped(["maria", "luca"]);
    expect(await read(view as never, "village")).toEqual(["legacy"]);
    expect(await read(store as never, "village")).toEqual([]);
    expect(await store.listUnscoped()).toEqual([]);
  });

  it("stays when a run is deleted", async () => {
    const { store, view } = await setUp();
    const other = store.scoped({ worldId: "village", runId: "2" });
    await write(view as never, "run 1", "village");
    await write(other as never, "run 2", "village");
    await view.clearScope();
    expect(await read(view as never, "village")).toEqual([]);
    expect(await read(other as never, "village")).toEqual(["run 2"]);
    expect(await read(store as never, "village")).toEqual(["legacy"]);
    await expect(store.clearScope()).rejects.toThrow("needs a scope");
    await expect(store.adoptUnscoped(["maria"])).rejects.toThrow("needs a scope");
  });
});

it("offers no way to delete everything", () => {
  for (const store of [RedisMemoryStore, Neo4jGraphStore, PgVectorStore, PgPersistenceStore]) {
    expect(Object.getOwnPropertyNames(store.prototype).filter((name) => /clearAll|drop|flush|truncate/i.test(name))).toEqual([]);
  }
});

describe("data on disk", () => {
  it("is there for a new connection, and creating the tables again keeps it", async () => {
    await Promise.all([emptyRedis(), emptyNeo4j(), emptyPostgres()]);
    const entry = { id: "m", agentId: "ada", worldId: "w", tick: 1, type: "action" as const, content: "sowed", timestamp: new Date(1000) };
    await open(new RedisMemoryStore(REDIS_URL)).save(entry);
    await open(new Neo4jGraphStore(...NEO4J)).addRelationship({ from: "ada", to: "bob", type: "knows", strength: 0.5, since: 1 });
    await (await createPersistence()).saveMemoryEntry(entry);

    expect(await open(new RedisMemoryStore(REDIS_URL)).getRecent("ada", 1)).toHaveLength(1);
    expect(await open(new Neo4jGraphStore(...NEO4J)).getRelationship("ada", "bob", "knows")).toMatchObject({ strength: 0.5 });
    expect(await (await createPersistence()).countMemoryEntries("ada", "w")).toBe(1);
  });
});
