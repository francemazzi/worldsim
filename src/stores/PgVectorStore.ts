import type { Pool, PoolClient } from "pg";
import type {
  VectorStore,
  VectorEntry,
  VectorQuery,
  VectorSearchResult,
  EmbeddingAdapter,
} from "../types/VectorTypes.js";
import { loadOptionalDriver } from "./optionalDriver.js";
import { requireScope, scopeKey, viewOf } from "./scope.js";
import type { ScopedStore, StoreScope, UnscopedData } from "../types/StoreScope.js";

const COLUMNS = "id, agent_id, content, embedding, metadata, timestamp, memory_entry_id";

/**
 * PostgreSQL + pgvector implementation of VectorStore.
 * Requires the `vector` extension to be enabled in the database.
 *
 * Uses a dedicated `vector_entries` table with a `embedding vector(N)` column
 * and the `<=>` cosine distance operator for similarity search.
 */
export class PgVectorStore implements VectorStore, ScopedStore {
  readonly scope: StoreScope | undefined = undefined;
  private pool: Pool;
  private dimensions: number;
  private embeddingAdapter?: EmbeddingAdapter | undefined;

  constructor(options: {
    connectionString?: string;
    dimensions?: number;
    embeddingAdapter?: EmbeddingAdapter;
  } = {}) {
    const { Pool } = loadOptionalDriver<typeof import("pg")>("pg", "PgVectorStore");
    this.pool = new Pool({
      connectionString:
        options.connectionString ??
        "postgresql://postgres:testpassword@localhost:5432/worldsim_test",
    });
    this.dimensions = options.dimensions ?? 1536;
    this.embeddingAdapter = options.embeddingAdapter;
  }

  async createTable(): Promise<void> {
    await this.pool.query("CREATE EXTENSION IF NOT EXISTS vector");
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS vector_entries (
        id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        content TEXT NOT NULL,
        embedding vector(${this.dimensions}) NOT NULL,
        metadata JSONB,
        timestamp TIMESTAMPTZ NOT NULL,
        memory_entry_id TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_vector_agent
        ON vector_entries (agent_id);

      CREATE TABLE IF NOT EXISTS scoped_vector_entries (
        scope TEXT NOT NULL,
        id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        content TEXT NOT NULL,
        embedding vector(${this.dimensions}) NOT NULL,
        metadata JSONB,
        timestamp TIMESTAMPTZ NOT NULL,
        memory_entry_id TEXT,
        PRIMARY KEY (scope, id)
      );
      CREATE INDEX IF NOT EXISTS idx_scoped_vector_agent
        ON scoped_vector_entries (scope, agent_id);
    `);
  }

  /** A view of the same database that holds only the vectors of one world, or of one run of it. */
  scoped(scope: StoreScope): PgVectorStore {
    return viewOf(this, scope);
  }

  async upsert(entry: VectorEntry): Promise<void> {
    await this.insert(this.pool, entry);
  }

  async upsertBatch(entries: VectorEntry[]): Promise<void> {
    if (entries.length === 0) return;
    await this.inTransaction(async (client) => {
      for (const entry of entries) await this.insert(client, entry);
    });
  }

  private async insert(client: Pick<PoolClient, "query">, entry: VectorEntry): Promise<void> {
    const values = [
      entry.id,
      entry.agentId,
      entry.content,
      `[${entry.embedding.join(",")}]`,
      entry.metadata ? JSON.stringify(entry.metadata) : null,
      entry.timestamp,
      entry.memoryEntryId ?? null,
    ];
    const { table, scope } = this.place();
    const scoped = scope.length > 0;
    await client.query(
      `INSERT INTO ${table} (${COLUMNS}${scoped ? ", scope" : ""})
       VALUES ($1, $2, $3, $4::vector, $5, $6, $7${scoped ? ", $8" : ""})
       ON CONFLICT (${scoped ? "scope, " : ""}id) DO UPDATE SET
         content = EXCLUDED.content,
         embedding = EXCLUDED.embedding,
         metadata = EXCLUDED.metadata,
         timestamp = EXCLUDED.timestamp`,
      [...values, ...scope],
    );
  }

  private async inTransaction(work: (client: PoolClient) => Promise<void>): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await work(client);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  /** Where the entries of this store are, and the condition that selects them, whose value is parameter `n`. */
  private place(n = 0): { table: string; scope: [] | [string]; only: string } {
    return this.scope
      ? { table: "scoped_vector_entries", scope: [scopeKey(this.scope)], only: ` AND scope = $${n}` }
      : { table: "vector_entries", scope: [], only: "" };
  }

  async search(query: VectorQuery): Promise<VectorSearchResult[]> {
    let embedding = query.embedding;

    if (!embedding && query.text && this.embeddingAdapter) {
      embedding = await this.embeddingAdapter.embed(query.text);
    }

    if (!embedding) return [];

    const topK = query.topK ?? 10;
    const minScore = query.minScore ?? 0;
    const embStr = `[${embedding.join(",")}]`;

    const { table, scope, only } = this.place(6);
    const result = await this.pool.query(
      `SELECT id, agent_id, content, metadata, timestamp, memory_entry_id,
              1 - (embedding <=> $1::vector) AS score
       FROM ${table}
       WHERE agent_id = $2
         AND 1 - (embedding <=> $1::vector) >= $3
         AND ($5::jsonb IS NULL OR metadata @> $5::jsonb)${only}
       ORDER BY embedding <=> $1::vector
       LIMIT $4`,
      [embStr, query.agentId, minScore, topK, query.filter ? JSON.stringify(query.filter) : null, ...scope],
    );

    return result.rows.map((row: Record<string, unknown>) => ({
      entry: {
        id: row["id"] as string,
        agentId: row["agent_id"] as string,
        content: row["content"] as string,
        embedding: [], // don't return full embedding from search
        metadata: (row["metadata"] as Record<string, unknown>) ?? undefined,
        timestamp: new Date(row["timestamp"] as string),
        memoryEntryId: (row["memory_entry_id"] as string) ?? undefined,
      },
      score: parseFloat(row["score"] as string),
    }));
  }

  async delete(agentId: string, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const { table, scope, only } = this.place(3);
    await this.pool.query(
      `DELETE FROM ${table} WHERE agent_id = $1 AND id = ANY($2)${only}`,
      [agentId, ids, ...scope],
    );
  }

  async clear(agentId: string): Promise<void> {
    const { table, scope, only } = this.place(2);
    await this.pool.query(`DELETE FROM ${table} WHERE agent_id = $1${only}`, [agentId, ...scope]);
  }

  /** Deletes the vectors of every agent in the scope. */
  async clearScope(): Promise<void> {
    await this.pool.query("DELETE FROM scoped_vector_entries WHERE scope = $1", [requireScope(this, "clearScope()")]);
  }

  /** The agents whose vectors belong to no world, with how many there are. */
  async listUnscoped(): Promise<UnscopedData[]> {
    const { rows } = await this.pool.query(
      'SELECT agent_id AS "agentId", count(*)::int AS records FROM vector_entries GROUP BY agent_id ORDER BY agent_id',
    );
    return rows as UnscopedData[];
  }

  /** Moves the vectors of these agents, which belong to no world, into the scope. */
  async adoptUnscoped(agentIds: string[]): Promise<void> {
    const scope = requireScope(this, "adoptUnscoped()");
    await this.inTransaction(async (client) => {
      await client.query(
        `INSERT INTO scoped_vector_entries (scope, ${COLUMNS})
         SELECT $1, ${COLUMNS} FROM vector_entries WHERE agent_id = ANY($2)
         ON CONFLICT (scope, id) DO NOTHING`,
        [scope, agentIds],
      );
      await client.query("DELETE FROM vector_entries WHERE agent_id = ANY($1)", [agentIds]);
    });
  }

  async disconnect(): Promise<void> {
    await this.pool.end();
  }
}
