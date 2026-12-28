import type { GraphStore, Relationship } from "../types/GraphTypes.js";
import { compareRelationships } from "./relationshipOrder.js";

export interface NeighborhoodConfig {
  /** Maximum number of active contacts. Default 20. */
  maxContacts: number;
  /** Strength decrease per tick of no interaction. Default 0.01. */
  decayRate: number;
  /** Minimum strength to remain in active neighborhood. Default 0.05. */
  minStrength: number;
  /** Group IDs this agent belongs to. */
  groups: string[];
}

/**
 * Returns a decay rate multiplier based on relationship validation status.
 * Validated relationships decay much slower; broken ones decay faster.
 */
function getDecayMultiplier(rel: Relationship): number {
  const status = (rel.metadata as { status?: string } | undefined)?.status;
  if (status === "validated") return 0.25;
  if (status === "mutual") return 0.5;
  if (status === "broken") return 2.0;
  return 1.0;
}

/** Ten small steps and one big one must cross `minStrength` at the same tick. */
const ROUNDING_TOLERANCE = 1e-9;

function relationshipKey(rel: Relationship): string {
  return JSON.stringify([rel.from, rel.to, rel.type]);
}

function contactOf(agentId: string, rel: Relationship): string {
  return rel.from === agentId ? rel.to : rel.from;
}

function strongestContacts(agentId: string, relationships: Relationship[], max: number): string[] {
  const ranked = [...relationships].sort(compareRelationships);
  return [...new Set(ranked.map((rel) => contactOf(agentId, rel)))].slice(0, max);
}

function excessRelationships(agentId: string, relationships: Relationship[], max: number): Relationship[] {
  if (relationships.length <= max) return [];
  const contacts = new Set(strongestContacts(agentId, relationships, max));
  return relationships.filter((rel) => !contacts.has(contactOf(agentId, rel)));
}

const DEFAULT_CONFIG: NeighborhoodConfig = {
  maxContacts: 20,
  decayRate: 0.01,
  minStrength: 0.05,
  groups: [],
};

/**
 * Manages the local neighborhood (social graph) for each agent.
 * Handles relationship decay, pruning, and group-scoped queries.
 */
export class NeighborhoodManager {
  private configs: Map<string, NeighborhoodConfig> = new Map();
  private neighborCache: Map<string, string[]> = new Map();
  private cacheTick = -1;

  /** @param tickMinutes How many minutes pass in the world during a tick. */
  constructor(private readonly tickMinutes = 1) {}

  /**
   * Registers an agent with its neighborhood configuration.
   */
  configure(agentId: string, config: Partial<NeighborhoodConfig>): void {
    this.configs.set(agentId, { ...DEFAULT_CONFIG, ...config });
  }

  getConfig(agentId: string): NeighborhoodConfig {
    return this.configs.get(agentId) ?? DEFAULT_CONFIG;
  }

  /**
   * Resets the per-tick neighbor cache. Call at the start of each tick.
   */
  resetTickCache(tick: number): void {
    if (tick !== this.cacheTick) {
      this.neighborCache.clear();
      this.cacheTick = tick;
    }
  }

  /**
   * Returns the active neighbors for an agent (contacts above min strength threshold).
   * The strongest maxContacts, strongest first. A contact with several relationships counts once.
   * Uses per-tick cache to avoid repeated GraphStore queries.
   */
  async getActiveNeighbors(
    agentId: string,
    graphStore: GraphStore,
  ): Promise<string[]> {
    const cached = this.neighborCache.get(agentId);
    if (cached) return cached;

    const config = this.getConfig(agentId);

    // No limit here: a contact can have several relationships and counts once.
    const relationships = await graphStore.getRelationships({
      agentId,
      minStrength: config.minStrength,
    });
    const neighbors = strongestContacts(agentId, relationships, config.maxContacts);

    this.neighborCache.set(agentId, neighbors);
    return neighbors;
  }

  /**
   * Decays an agent's relationships by the time passed since they were last
   * updated. Removes those that fall below the minimum strength.
   */
  async decayRelationships(
    agentId: string,
    currentTick: number,
    graphStore: GraphStore,
  ): Promise<void> {
    const relationships = await graphStore.getRelationships({ agentId });
    const { decayed, expired } = this.decay(relationships, currentTick);
    await this.applyChanges(graphStore, decayed, expired);
  }

  /**
   * How much each relationship is worth at `currentTick`. Decay counts from the
   * last interaction or the last decay, whichever is later, and follows the
   * settings of the agent the relationship starts from. The result therefore
   * does not depend on how often this runs or on which agents were active.
   */
  private decay(
    relationships: Relationship[],
    currentTick: number,
  ): { kept: Relationship[]; decayed: Relationship[]; expired: Relationship[] } {
    const kept: Relationship[] = [];
    const decayed: Relationship[] = [];
    const expired: Relationship[] = [];
    for (const rel of relationships) {
      const { decayRate, minStrength } = this.getConfig(rel.from);
      const updatedAt = Math.max(rel.lastInteraction ?? rel.since, rel.lastDecay ?? -Infinity);
      const elapsed = (currentTick - updatedAt) * this.tickMinutes;
      if (elapsed <= 0) {
        kept.push(rel);
        continue;
      }
      const strength = Math.max(0, rel.strength - decayRate * elapsed * getDecayMultiplier(rel));
      if (strength < minStrength - ROUNDING_TOLERANCE) {
        expired.push(rel);
        continue;
      }
      const current = strength === rel.strength ? rel : { ...rel, strength, lastDecay: currentTick };
      if (current !== rel) decayed.push(current);
      kept.push(current);
    }
    return { kept, decayed, expired };
  }

  private async applyChanges(
    graphStore: GraphStore,
    decayed: Relationship[],
    removed: Relationship[],
  ): Promise<void> {
    await Promise.all(
      decayed.map(({ from, to, type, strength, lastDecay }) =>
        graphStore.updateRelationship(from, to, type, { strength, lastDecay: lastDecay! }),
      ),
    );
    if (removed.length === 0) return;
    const entries = removed.map(({ from, to, type }) => ({ from, to, type }));
    if (graphStore.removeRelationshipBatch) {
      await graphStore.removeRelationshipBatch(entries);
    } else {
      await Promise.all(
        entries.map((r) => graphStore.removeRelationship(r.from, r.to, r.type)),
      );
    }
  }

  /**
   * Keeps the relationships with the strongest maxContacts and removes the others.
   */
  async pruneToMax(
    agentId: string,
    graphStore: GraphStore,
  ): Promise<void> {
    const config = this.getConfig(agentId);
    const relationships = await graphStore.getRelationships({ agentId });

    const toRemove = excessRelationships(agentId, relationships, config.maxContacts);

    for (const rel of toRemove) {
      await graphStore.removeRelationship(rel.from, rel.to, rel.type);
    }
  }

  /**
   * Decays the relationships of several agents, each one once, then keeps the
   * strongest `maxContacts` of every agent.
   */
  async decayAndPruneBatch(
    agentIds: string[],
    currentTick: number,
    graphStore: GraphStore,
  ): Promise<void> {
    const byAgent = await Promise.all(
      agentIds.map((agentId) => graphStore.getRelationships({ agentId })),
    );
    const unique = new Map(byAgent.flat().map((rel) => [relationshipKey(rel), rel]));
    const { kept, decayed, expired } = this.decay([...unique.values()], currentTick);
    const current = new Map(kept.map((rel) => [relationshipKey(rel), rel]));

    const pruned = new Map<string, Relationship>();
    agentIds.forEach((agentId, i) => {
      const { maxContacts } = this.getConfig(agentId);
      const relationships = byAgent[i]!.flatMap((rel) => current.get(relationshipKey(rel)) ?? []);
      for (const rel of excessRelationships(agentId, relationships, maxContacts)) {
        pruned.set(relationshipKey(rel), rel);
      }
    });

    await this.applyChanges(
      graphStore,
      decayed.filter((rel) => !pruned.has(relationshipKey(rel))),
      [...expired, ...pruned.values()],
    );
  }

  /**
   * Gets all agents in the same group(s) as the given agent.
   * Queries all agents' configs to find group overlap.
   */
  getGroupMembers(agentId: string): string[] {
    const config = this.getConfig(agentId);
    if (config.groups.length === 0) return [];

    const members: string[] = [];
    const agentGroups = new Set(config.groups);

    for (const [otherId, otherConfig] of this.configs) {
      if (otherId === agentId) continue;
      if (otherConfig.groups.some((g) => agentGroups.has(g))) {
        members.push(otherId);
      }
    }

    return members;
  }

  /**
   * Gets the groups an agent belongs to.
   */
  getGroups(agentId: string): string[] {
    return this.getConfig(agentId).groups;
  }

  clear(): void {
    this.configs.clear();
  }
}
