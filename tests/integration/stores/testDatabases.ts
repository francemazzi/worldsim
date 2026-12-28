import { Redis } from "ioredis";
import neo4j, { type Driver } from "neo4j-driver";
import pg from "pg";

/** The services of `docker-compose.test.yml`, unless `TEST_*` variables say otherwise. */
export const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:16399";
export const POSTGRES_URL =
  process.env.TEST_POSTGRES_URL ?? "postgresql://postgres:testpassword@localhost:15432/worldsim_test";
export const NEO4J: [uri: string, user: string, password: string] = [
  process.env.TEST_NEO4J_URI ?? "bolt://localhost:17687",
  process.env.TEST_NEO4J_USER ?? "neo4j",
  process.env.TEST_NEO4J_PASSWORD ?? "testpassword",
];

/** Redis and Neo4j databases have no useful name, so the first run leaves a mark in an empty one. */
const MARK = "worldsim-test-database";

function refuse(database: string): never {
  throw new Error(`${database} holds data and is not marked as a test database: nothing was deleted.`);
}

export async function emptyRedis(url = REDIS_URL): Promise<void> {
  const redis = new Redis(url, { maxRetriesPerRequest: 1 });
  try {
    if (await redis.dbsize() > 0 && !await redis.exists(MARK)) refuse("Redis");
    await redis.flushdb();
    await redis.set(MARK, "1");
  } finally {
    redis.disconnect();
  }
}

export async function emptyNeo4j([uri, user, password] = NEO4J): Promise<void> {
  const driver: Driver = neo4j.driver(uri, neo4j.auth.basic(user, password));
  const session = driver.session();
  try {
    const { records } = await session.run(
      "OPTIONAL MATCH (n) RETURN count(n) AS nodes, count(CASE WHEN n:TestDatabase AND n.mark = $mark THEN 1 END) AS marks",
      { mark: MARK },
    );
    if (records[0]!.get("nodes").toNumber() > 0 && records[0]!.get("marks").toNumber() === 0) refuse("Neo4j");
    await session.run("MATCH (n) WHERE NOT n:TestDatabase DETACH DELETE n");
    await session.run("MERGE (:TestDatabase {mark: $mark})", { mark: MARK });
  } finally {
    await session.close();
    await driver.close();
  }
}

/** Drops every table. The name of the database must say that it is for tests. */
export async function emptyPostgres(url = POSTGRES_URL): Promise<void> {
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!/(^|[_-])test($|[_-])/.test(name)) {
    throw new Error(`"${name}" is not the name of a test database: nothing was deleted.`);
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query("SET client_min_messages = warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public");
  } finally {
    await client.end();
  }
}
