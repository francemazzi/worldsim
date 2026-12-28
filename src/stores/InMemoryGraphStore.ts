import { scopeKey } from "./scope.js";
import type { StoreScope } from "../types/StoreScope.js";
import type {
  GraphStore,
  Relationship,
  GraphQuery,
} from "../types/GraphTypes.js";
import { compareRelationships } from "../graph/relationshipOrder.js";

function relKey(from: string, to: string, type: string): string {
  return JSON.stringify([from, to, type]);
}

/**
 * In-memory GraphStore — no external dependencies.
 * Data lives only in the process. Use this when you don't need Neo4j
 * but still want agents to track relationships across ticks.
 */
export class InMemoryGraphStore implements GraphStore {
  private readonly scopes: Map<string, InMemoryGraphStore> = new Map();
  private relationships: Map<string, Relationship> = new Map();
  /** Keys of the relationships of each agent, in both directions. */
  private keysByAgent: Map<string, Set<string>> = new Map();

  /** A store with only the data of one world, or of one run of it. The same scope gives the same store. */
  scoped(scope: StoreScope): InMemoryGraphStore {
    const key = scopeKey(scope);
    const store = this.scopes.get(key) ?? new InMemoryGraphStore();
    this.scopes.set(key, store);
    return store;
  }

  async addRelationship(rel: Relationship): Promise<void> {
    const key = relKey(rel.from, rel.to, rel.type);
    this.relationships.set(key, rel);
    for (const agentId of [rel.from, rel.to]) {
      const keys = this.keysByAgent.get(agentId);
      if (keys) keys.add(key);
      else this.keysByAgent.set(agentId, new Set([key]));
    }
  }

  async updateRelationship(
    from: string,
    to: string,
    type: string,
    updates: Partial<Relationship>,
  ): Promise<void> {
    const existing = this.relationships.get(relKey(from, to, type));
    if (!existing) return;
    const updated = { ...existing, ...updates };
    if (updated.from !== from || updated.to !== to || updated.type !== type) {
      await this.removeRelationship(from, to, type);
    }
    await this.addRelationship(updated);
  }

  async getRelationships(query: GraphQuery): Promise<Relationship[]> {
    const { relationshipTypes, minStrength, limit } = query;
    return this.relationshipsOf(query.agentId)
      .filter((r) => !relationshipTypes?.length || relationshipTypes.includes(r.type))
      .filter((r) => minStrength == null || r.strength >= minStrength)
      .sort(compareRelationships)
      .slice(0, limit ?? undefined);
  }

  async getRelationship(
    from: string,
    to: string,
    type: string,
  ): Promise<Relationship | null> {
    return this.relationships.get(relKey(from, to, type)) ?? null;
  }

  async removeRelationship(
    from: string,
    to: string,
    type: string,
  ): Promise<void> {
    const key = relKey(from, to, type);
    this.relationships.delete(key);
    for (const agentId of [from, to]) {
      const keys = this.keysByAgent.get(agentId);
      keys?.delete(key);
      if (keys?.size === 0) this.keysByAgent.delete(agentId);
    }
  }

  async getConnectedAgents(agentId: string): Promise<string[]> {
    const connected = new Set<string>();
    for (const r of this.relationshipsOf(agentId)) {
      if (r.from === agentId) connected.add(r.to);
      if (r.to === agentId) connected.add(r.from);
    }
    return Array.from(connected);
  }

  private relationshipsOf(agentId: string): Relationship[] {
    return Array.from(this.keysByAgent.get(agentId) ?? [], (key) => this.relationships.get(key)!);
  }
}
