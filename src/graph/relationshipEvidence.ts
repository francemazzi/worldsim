import type { GraphStore, Relationship } from "../types/GraphTypes.js";

/**
 * How each kind of evidence changes what one agent feels about another. The three relationships are
 * separate: `knows` is familiarity, `trusts` is trust, `agrees` is agreement.
 */
export const RELATIONSHIP_EVIDENCE = {
  /** It heard and understood the other. */
  heard: { type: "knows", change: 0.1 },
  /** The other answered something it had said. */
  answered: { type: "trusts", change: 0.1 },
  /** Something the other claimed proved true. */
  confirmed: { type: "trusts", change: 0.1 },
  /** Something the other claimed proved false. */
  contradicted: { type: "trusts", change: -0.2 },
  agreed: { type: "agrees", change: 0.1 },
  disagreed: { type: "agrees", change: -0.1 },
} as const satisfies Record<string, { type: string; change: number }>;

export type RelationshipEvidenceKind = keyof typeof RELATIONSHIP_EVIDENCE;

export interface RelationshipEvidence {
  /** Whose view of the other changes. */
  from: string;
  to: string;
  kind: RelationshipEvidenceKind;
  tick: number;
}

/**
 * Applies evidence to the relationships of a store. The engine records only `heard` and `answered`:
 * whether a claim was true, or two agents agree, is for a plugin or the application to say.
 */
export async function recordRelationshipEvidence(store: GraphStore, evidence: RelationshipEvidence[]): Promise<void> {
  const changes = evidence
    .filter(({ from, to }) => from !== to)
    .map(({ from, to, kind, tick }) => ({ from, to, tick, ...RELATIONSHIP_EVIDENCE[kind] }));

  const increases = changes.filter(({ change }) => change > 0);
  if (store.upsertRelationshipBatch && increases.length > 0) {
    await store.upsertRelationshipBatch(increases.map(({ change, ...rel }) => ({ ...rel, strengthIncrement: change })));
  }

  for (const { from, to, type, change, tick } of store.upsertRelationshipBatch ? changes.filter((c) => c.change < 0) : changes) {
    const existing = await store.getRelationship(from, to, type);
    if (existing) {
      const strength = Math.max(0, Math.min(1, existing.strength + change));
      await store.updateRelationship(from, to, type, { strength, lastInteraction: tick });
    } else if (change > 0) {
      await store.addRelationship({ from, to, type, strength: change, since: tick, lastInteraction: tick });
    }
  }
}

/**
 * In earlier versions trust grew each time an agent heard another. This lowers the `trusts` relationships
 * that grew that way to at most `strength`, by default what one answer is worth, and keeps the
 * previous value in `metadata.strengthFromExposure`. Relationships that no contact ever changed stay
 * as they are, and nothing is removed. Running it again changes nothing. Returns what it changed.
 */
export async function migrateExposureTrust(
  store: GraphStore,
  agentIds: string[],
  strength: number = RELATIONSHIP_EVIDENCE.answered.change,
): Promise<Relationship[]> {
  const migrated: Relationship[] = [];
  for (const agentId of agentIds) {
    for (const rel of await store.getRelationships({ agentId, relationshipTypes: ["trusts"] })) {
      if (rel.from !== agentId || rel.lastInteraction == null || rel.metadata?.["strengthFromExposure"] != null) continue;
      const updates = {
        strength: Math.min(rel.strength, strength),
        metadata: { ...rel.metadata, strengthFromExposure: rel.strength },
      };
      await store.updateRelationship(rel.from, rel.to, rel.type, updates);
      migrated.push({ ...rel, ...updates });
    }
  }
  return migrated;
}
