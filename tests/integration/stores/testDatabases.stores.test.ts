import { afterEach, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import neo4j from "neo4j-driver";
import { emptyNeo4j, emptyPostgres, emptyRedis, NEO4J, POSTGRES_URL, REDIS_URL } from "./testDatabases.js";

/** Another database of the same Redis, used by this file only. */
const OTHER_REDIS = new URL("/9", REDIS_URL).href;

describe("the cleanup of the test databases", () => {
  afterEach(async () => {
    const redis = new Redis(OTHER_REDIS);
    await redis.del("customer", "worldsim-test-database");
    await redis.quit();
  });

  it("refuses a Postgres database whose name is not a test one", async () => {
    for (const name of ["worldsim", "postgres", "contest", "latest"]) {
      await expect(emptyPostgres(new URL(`/${name}`, POSTGRES_URL).href)).rejects.toThrow("nothing was deleted");
    }
    await expect(emptyPostgres()).resolves.toBeUndefined();
  });

  it("refuses a Redis database that holds data of others", async () => {
    const redis = new Redis(OTHER_REDIS);
    await redis.set("customer", "data");
    await expect(emptyRedis(OTHER_REDIS)).rejects.toThrow("nothing was deleted");
    expect(await redis.get("customer")).toBe("data");

    await redis.del("customer");
    await emptyRedis(OTHER_REDIS);
    await redis.set("customer", "test data");
    await emptyRedis(OTHER_REDIS);
    expect(await redis.exists("customer")).toBe(0);
    await redis.quit();
  });

  it("refuses a Neo4j database that holds data of others", async () => {
    await emptyNeo4j();
    const driver = neo4j.driver(NEO4J[0], neo4j.auth.basic(NEO4J[1], NEO4J[2]));
    try {
      await driver.executeQuery("MATCH (n:TestDatabase) DELETE n");
      await driver.executeQuery("CREATE (:Customer)");
      await expect(emptyNeo4j()).rejects.toThrow("nothing was deleted");
      const { records } = await driver.executeQuery("MATCH (n:Customer) RETURN count(n) AS n");
      expect(records[0]!.get("n").toNumber()).toBe(1);
    } finally {
      await driver.executeQuery("MATCH (n:Customer) DELETE n");
      await driver.close();
    }
    await expect(emptyNeo4j()).resolves.toBeUndefined();
  });
});
