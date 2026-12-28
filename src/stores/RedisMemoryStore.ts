import type { Redis } from "ioredis";
import { loadOptionalDriver } from "./optionalDriver.js";
import { requireScope, scopeKey, viewOf } from "./scope.js";
import type { ScopedStore, StoreScope, UnscopedData } from "../types/StoreScope.js";
import type {
  MemoryStore,
  MemoryEntry,
  MemoryQuery,
} from "../types/MemoryTypes.js";

const PREFIX = "worldsim:memory:";
const SCOPED_PREFIX = "worldsim:scoped-memory:";

export class RedisMemoryStore implements MemoryStore, ScopedStore {
  readonly scope: StoreScope | undefined = undefined;
  private redis: Redis;

  constructor(redisUrl = "redis://localhost:6379") {
    const { Redis } = loadOptionalDriver<typeof import("ioredis")>("ioredis", "RedisMemoryStore");
    this.redis = new Redis(redisUrl);
  }

  /** A view of the same database that holds only the memories of one world, or of one run of it. */
  scoped(scope: StoreScope): RedisMemoryStore {
    return viewOf(this, scope);
  }

  private agentKey(agentId: string): string {
    return this.scope ? `${SCOPED_PREFIX}${scopeKey(this.scope)}:${agentId}` : `${PREFIX}${agentId}`;
  }

  /** Deletes the memories of every agent in the scope. */
  async clearScope(): Promise<void> {
    const prefix = `${SCOPED_PREFIX}${requireScope(this, "clearScope()")}:`;
    for (const keys of await this.scan(prefix)) if (keys.length > 0) await this.redis.del(...keys);
  }

  /** The agents whose memories belong to no world, with how many there are. */
  async listUnscoped(): Promise<UnscopedData[]> {
    const agents = (await this.scan(PREFIX)).flat().map((key) => key.slice(PREFIX.length)).sort();
    return Promise.all(agents.map(async (agentId) => ({
      agentId, records: await this.redis.zcard(`${PREFIX}${agentId}`),
    })));
  }

  /** Moves the memories of these agents, which belong to no world, into the scope. */
  async adoptUnscoped(agentIds: string[]): Promise<void> {
    requireScope(this, "adoptUnscoped()");
    for (const agentId of agentIds) {
      const own = this.agentKey(agentId);
      await this.redis.multi().zunionstore(own, 2, own, `${PREFIX}${agentId}`, "AGGREGATE", "MAX").del(`${PREFIX}${agentId}`).exec();
    }
  }

  private async scan(prefix: string): Promise<string[][]> {
    const pattern = `${prefix.replace(/[[\]*?\\]/g, "\\$&")}*`;
    const pages: string[][] = [];
    let cursor = "0";
    do {
      const [next, keys] = await this.redis.scan(cursor, "MATCH", pattern, "COUNT", 500);
      pages.push(keys);
      cursor = next;
    } while (cursor !== "0");
    return pages;
  }

  async save(entry: MemoryEntry): Promise<void> {
    const serialized = JSON.stringify({
      ...entry,
      timestamp: entry.timestamp.toISOString(),
    });
    const score = entry.timestamp.getTime();
    await this.redis.zadd(this.agentKey(entry.agentId), score, serialized);
  }

  async saveBatch(entries: MemoryEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const pipeline = this.redis.pipeline();
    for (const entry of entries) {
      const serialized = JSON.stringify({
        ...entry,
        timestamp: entry.timestamp.toISOString(),
      });
      const score = entry.timestamp.getTime();
      pipeline.zadd(this.agentKey(entry.agentId), score, serialized);
    }
    await pipeline.exec();
  }

  async query(query: MemoryQuery): Promise<MemoryEntry[]> {
    const raw = await this.redis.zrevrange(
      this.agentKey(query.agentId),
      0,
      -1,
    );

    let entries: MemoryEntry[] = raw.map((s) => {
      const parsed = JSON.parse(s) as MemoryEntry & { timestamp: string };
      return { ...parsed, timestamp: new Date(parsed.timestamp) };
    });

    if (query.types && query.types.length > 0) {
      entries = entries.filter((e) => query.types!.includes(e.type));
    }

    if (query.since != null) {
      entries = entries.filter((e) => e.tick >= query.since!);
    }

    if (query.search) {
      const term = query.search.toLowerCase();
      entries = entries.filter((e) =>
        e.content.toLowerCase().includes(term),
      );
    }

    if (query.limit != null) {
      entries = entries.slice(0, query.limit);
    }

    return entries;
  }

  async getRecent(agentId: string, limit: number): Promise<MemoryEntry[]> {
    return this.query({ agentId, limit });
  }

  async clear(agentId: string): Promise<void> {
    await this.redis.del(this.agentKey(agentId));
  }

  async disconnect(): Promise<void> {
    await this.redis.quit();
  }
}
