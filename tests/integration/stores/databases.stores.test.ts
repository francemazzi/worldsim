import { afterEach, describe, expect, it } from "vitest";
import { Neo4jGraphStore } from "../../../src/stores/Neo4jGraphStore.js";
import { PgPersistenceStore } from "../../../src/stores/PgPersistenceStore.js";
import { PgVectorStore } from "../../../src/stores/PgVectorStore.js";
import { RedisMemoryStore } from "../../../src/stores/RedisMemoryStore.js";
import { describeGraphStoreContract } from "../../contracts/graphStoreContract.js";
import { describeMemoryStoreContract } from "../../contracts/memoryStoreContract.js";
import { describePersistenceStoreContract } from "../../contracts/persistenceStoreContract.js";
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

describeMemoryStoreContract("RedisMemoryStore", async () => {
  await emptyRedis();
  return open(new RedisMemoryStore(REDIS_URL));
});

describeGraphStoreContract("Neo4jGraphStore", async () => {
  await emptyNeo4j();
  return open(new Neo4jGraphStore(...NEO4J));
});

describeVectorStoreContract("PgVectorStore", async () => {
  await emptyPostgres();
  const store = open(new PgVectorStore({ connectionString: POSTGRES_URL, dimensions: 3 }));
  await store.createTable();
  return store;
});

describePersistenceStoreContract("PgPersistenceStore", async () => {
  await emptyPostgres();
  return createPersistence();
});

async function createPersistence(): Promise<PgPersistenceStore> {
  const store = open(new PgPersistenceStore(POSTGRES_URL));
  await store.createTables();
  return store;
}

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
