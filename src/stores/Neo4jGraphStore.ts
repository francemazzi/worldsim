import type { Driver, QueryResult, Record as Neo4jRecord, Session } from "neo4j-driver";
import { loadOptionalDriver } from "./optionalDriver.js";
import { requireScope, scopeKey, viewOf } from "./scope.js";
import type { ScopedStore, StoreScope, UnscopedData } from "../types/StoreScope.js";
import type {
  GraphStore,
  Relationship,
  GraphQuery,
  RelationshipUpsert,
} from "../types/GraphTypes.js";

/** The driver returns integers as objects, unless it is configured not to. */
function toNumber(value: number | { toNumber(): number }): number {
  return typeof value === "object" ? value.toNumber() : value;
}

function toRelationship(record: Neo4jRecord): Relationship {
  const r = record.get("r").properties;
  return {
    from: record.get("fromId"),
    to: record.get("toId"),
    type: r.type,
    strength: toNumber(r.strength),
    since: toNumber(r.since),
    ...(r.lastInteraction != null ? { lastInteraction: toNumber(r.lastInteraction) } : {}),
    ...(r.lastDecay != null ? { lastDecay: toNumber(r.lastDecay) } : {}),
    ...(r.metadata ? { metadata: JSON.parse(r.metadata) } : {}),
  };
}

export class Neo4jGraphStore implements GraphStore, ScopedStore {
  readonly scope: StoreScope | undefined = undefined;
  private readonly neo4j: typeof import("neo4j-driver");
  private driver: Driver;

  constructor(
    uri = "bolt://localhost:7687",
    user = "neo4j",
    password = "testpassword",
  ) {
    this.neo4j = loadOptionalDriver<typeof import("neo4j-driver")>("neo4j-driver", "Neo4jGraphStore");
    this.driver = this.neo4j.driver(uri, this.neo4j.auth.basic(user, password));
  }

  /** A view of the same database that holds only the relationships of one world, or of one run of it. */
  scoped(scope: StoreScope): Neo4jGraphStore {
    return viewOf(this, scope);
  }

  /** Label and properties of an agent. The ones with a scope have a label of their own. */
  private agent(id?: string): string {
    if (!this.scope) return id ? `:Agent {id: ${id}}` : ":Agent";
    return `:ScopedAgent {${id ? `id: ${id}, ` : ""}scope: $scope}`;
  }

  private run(session: Session, query: string, params: Record<string, unknown>): Promise<QueryResult> {
    return session.run(query, this.scope ? { ...params, scope: scopeKey(this.scope) } : params);
  }

  async addRelationship(rel: Relationship): Promise<void> {
    const session = this.driver.session();
    try {
      await this.run(
        session,
        `
        MERGE (a${this.agent("$from")})
        MERGE (b${this.agent("$to")})
        CREATE (a)-[r:RELATES {type: $type, strength: $strength, since: $since, lastInteraction: $lastInteraction, lastDecay: $lastDecay, metadata: $metadata}]->(b)
        `,
        {
          from: rel.from,
          to: rel.to,
          type: rel.type,
          strength: rel.strength,
          since: this.neo4j.int(rel.since),
          lastInteraction: rel.lastInteraction != null
            ? this.neo4j.int(rel.lastInteraction)
            : null,
          lastDecay: rel.lastDecay != null ? this.neo4j.int(rel.lastDecay) : null,
          metadata: JSON.stringify(rel.metadata ?? {}),
        },
      );
    } finally {
      await session.close();
    }
  }

  async updateRelationship(
    from: string,
    to: string,
    type: string,
    updates: Partial<Relationship>,
  ): Promise<void> {
    const session = this.driver.session();
    try {
      const setClauses: string[] = [];
      const params: Record<string, unknown> = { from, to, type };

      if (updates.strength != null) {
        setClauses.push("r.strength = $strength");
        params.strength = updates.strength;
      }
      if (updates.lastInteraction != null) {
        setClauses.push("r.lastInteraction = $lastInteraction");
        params.lastInteraction = this.neo4j.int(updates.lastInteraction);
      }
      if (updates.lastDecay != null) {
        setClauses.push("r.lastDecay = $lastDecay");
        params.lastDecay = this.neo4j.int(updates.lastDecay);
      }
      if (updates.metadata) {
        setClauses.push("r.metadata = $metadata");
        params.metadata = JSON.stringify(updates.metadata);
      }

      if (setClauses.length === 0) return;

      await this.run(
        session,
        `
        MATCH (a${this.agent("$from")})-[r:RELATES {type: $type}]->(b${this.agent("$to")})
        SET ${setClauses.join(", ")}
        `,
        params,
      );
    } finally {
      await session.close();
    }
  }

  async getRelationships(query: GraphQuery): Promise<Relationship[]> {
    const session = this.driver.session();
    try {
      const result = await this.run(
        session,
        `
        MATCH (${this.agent("$agentId")})-[r:RELATES]-(${this.agent()})
        WITH DISTINCT r, startNode(r).id AS fromId, endNode(r).id AS toId
        WHERE ($types IS NULL OR r.type IN $types)
          AND ($minStrength IS NULL OR r.strength >= $minStrength)
        RETURN r, fromId, toId
        ORDER BY r.strength DESC, fromId, toId, r.type
        ${query.limit != null ? "LIMIT $limit" : ""}
        `,
        {
          agentId: query.agentId,
          types: query.relationshipTypes?.length ? query.relationshipTypes : null,
          minStrength: query.minStrength ?? null,
          ...(query.limit != null ? { limit: this.neo4j.int(query.limit) } : {}),
        },
      );
      return result.records.map(toRelationship);
    } finally {
      await session.close();
    }
  }

  async getRelationship(
    from: string,
    to: string,
    type: string,
  ): Promise<Relationship | null> {
    const session = this.driver.session();
    try {
      const result = await this.run(
        session,
        `
        MATCH (a${this.agent("$from")})-[r:RELATES {type: $type}]->(b${this.agent("$to")})
        RETURN r, a.id AS fromId, b.id AS toId
        LIMIT 1
        `,
        { from, to, type },
      );

      if (result.records.length === 0) return null;

      return toRelationship(result.records[0]!);
    } finally {
      await session.close();
    }
  }

  async removeRelationship(
    from: string,
    to: string,
    type: string,
  ): Promise<void> {
    const session = this.driver.session();
    try {
      await this.run(
        session,
        `
        MATCH (a${this.agent("$from")})-[r:RELATES {type: $type}]->(b${this.agent("$to")})
        DELETE r
        `,
        { from, to, type },
      );
    } finally {
      await session.close();
    }
  }

  async getConnectedAgents(agentId: string): Promise<string[]> {
    const session = this.driver.session();
    try {
      const result = await this.run(
        session,
        `
        MATCH (a${this.agent("$agentId")})-[:RELATES]-(b${this.agent()})
        RETURN DISTINCT b.id AS connectedId
        `,
        { agentId },
      );
      return result.records.map((r) => r.get("connectedId") as string);
    } finally {
      await session.close();
    }
  }

  async upsertRelationshipBatch(upserts: RelationshipUpsert[]): Promise<void> {
    if (upserts.length === 0) return;
    const session = this.driver.session();
    try {
      await this.run(
        session,
        `UNWIND $upserts AS u
         MERGE (a${this.agent("u.fromId")})
         MERGE (b${this.agent("u.toId")})
         MERGE (a)-[r:RELATES {type: u.relType}]->(b)
         ON CREATE SET r.strength = u.inc, r.since = u.tick, r.lastInteraction = u.tick, r.metadata = '{}'
         ON MATCH SET r.strength = CASE WHEN r.strength + u.inc > 1.0 THEN 1.0 ELSE r.strength + u.inc END, r.lastInteraction = u.tick`,
        {
          upserts: upserts.map(u => ({
            fromId: u.from,
            toId: u.to,
            relType: u.type,
            inc: u.strengthIncrement,
            tick: u.tick,
          })),
        },
      );
    } finally {
      await session.close();
    }
  }

  /** Deletes the relationships of every agent in the scope. */
  async clearScope(): Promise<void> {
    requireScope(this, "clearScope()");
    await this.once(`MATCH (a${this.agent()}) DETACH DELETE a`);
  }

  /** The agents whose relationships belong to no world, with how many each one has. */
  async listUnscoped(): Promise<UnscopedData[]> {
    const { records } = await this.once(
      "MATCH (a:Agent)-[r:RELATES]-(:Agent) RETURN a.id AS agentId, count(DISTINCT r) AS records ORDER BY agentId",
    );
    return records.map((record) => ({ agentId: record.get("agentId"), records: toNumber(record.get("records")) }));
  }

  /** Moves the relationships among these agents, which belong to no world, into the scope. */
  async adoptUnscoped(agentIds: string[]): Promise<void> {
    requireScope(this, "adoptUnscoped()");
    await this.once(
      `MATCH (from:Agent)-[old:RELATES]->(to:Agent) WHERE from.id IN $agentIds AND to.id IN $agentIds
       MERGE (a${this.agent("from.id")})
       MERGE (b${this.agent("to.id")})
       CREATE (a)-[r:RELATES]->(b) SET r = properties(old)
       DELETE old`,
      { agentIds },
    );
  }

  private async once(query: string, params: Record<string, unknown> = {}): Promise<QueryResult> {
    const session = this.driver.session();
    try {
      return await this.run(session, query, params);
    } finally {
      await session.close();
    }
  }

  async disconnect(): Promise<void> {
    await this.driver.close();
  }
}
