import type { WorldSimPlugin, AgentTool } from "../../types/PluginTypes.js";
import type { WorldContext } from "../../types/WorldTypes.js";
import type {
  GraphStore,
  Relationship,
  RelationshipTypeDefinition,
} from "../../types/GraphTypes.js";
import { DEFAULT_LOCALE, perLocale } from "../../prompts/locale.js";
import type { Locale } from "../../types/LocaleTypes.js";
import { relationshipTexts } from "./locales/relationships.js";

/* ------------------------------------------------------------------ */
/*  Relationship validation metadata                                   */
/* ------------------------------------------------------------------ */

export interface RelationshipMeta {
  status: "proposed" | "mutual" | "validated" | "broken";
  declaredBy: string[];
  socialWitnesses: string[];
  typeId: string;
  customDescription?: string | undefined;
  brokenBy?: string | undefined;
  brokenAt?: number | undefined;
  proposedAt: number;
  validatedAt?: number | undefined;
}

/* ------------------------------------------------------------------ */
/*  Default relationship types                                         */
/* ------------------------------------------------------------------ */

const DEFAULT_TYPES: RelationshipTypeDefinition[] = Object.entries(relationshipTexts[DEFAULT_LOCALE].types)
  .map(([id, [title, description]]) => ({ id, title, description, predefined: true }));

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function getMeta(rel: Relationship): RelationshipMeta | undefined {
  if (!rel.metadata || !("status" in rel.metadata)) return undefined;
  return rel.metadata as unknown as RelationshipMeta;
}

function setMeta(rel: Partial<Relationship>, meta: RelationshipMeta): void {
  rel.metadata = meta as unknown as Record<string, unknown>;
}

/* ------------------------------------------------------------------ */
/*  Plugin options                                                     */
/* ------------------------------------------------------------------ */

export interface RelationshipPluginOptions {
  graphStore: GraphStore;
  customTypes?: RelationshipTypeDefinition[] | undefined;
}

/* ------------------------------------------------------------------ */
/*  RelationshipPlugin                                                 */
/* ------------------------------------------------------------------ */

export class RelationshipPlugin implements WorldSimPlugin {
  readonly name = "relationships";
  readonly version = "1.0.0";
  readonly parallel = false;
  /** The tools in the language of the world. */
  readonly toolsIn: (locale: Locale) => AgentTool[];
  readonly typeRegistry: Map<string, RelationshipTypeDefinition>;

  constructor(options: RelationshipPluginOptions) {
    const { graphStore, customTypes } = options;

    // Build type registry: defaults + custom
    this.typeRegistry = new Map<string, RelationshipTypeDefinition>();
    for (const t of DEFAULT_TYPES) this.typeRegistry.set(t.id, t);
    if (customTypes) {
      for (const t of customTypes) this.typeRegistry.set(t.id, t);
    }

    this.toolsIn = perLocale((locale) => this.createTools(graphStore, locale));
  }

  get tools(): AgentTool[] {
    return this.toolsIn(DEFAULT_LOCALE);
  }

  private createTools(graphStore: GraphStore, locale: Locale): AgentTool[] {
    const { typeRegistry } = this;
    const t = relationshipTexts[locale];
    const { keys: k } = t;
    const titleOf = (type: string): string => {
      const known = typeRegistry.get(type);
      return (known && DEFAULT_TYPES.includes(known) ? t.types[type]?.[0] : known?.title) ?? type;
    };

    // ── Tool: declare_relationship ────────────────────────────────
    const declareRelationship: AgentTool = {
      name: "declare_relationship",
      effect: "simulated-write",
      description: t.declare,
      inputSchema: {
        type: "object",
        properties: {
          from: { type: "string", description: t.ownId },
          target: { type: "string", description: t.otherId },
          type: { type: "string", description: t.declaredType },
          description: { type: "string", description: t.declaredDescription },
        },
        required: ["from", "target", "type"],
      },
      async execute(input: unknown, ctx: WorldContext) {
        const { from, target, type, description } = input as {
          from: string;
          target: string;
          type: string;
          description?: string;
        };

        if (from === target) {
          return { [k.error]: t.withSelf };
        }

        // Register custom type if unknown
        if (!typeRegistry.has(type)) {
          typeRegistry.set(type, {
            id: type,
            title: type,
            description: description ?? t.customType(type),
            predefined: false,
          });
        }

        const title = titleOf(type);

        // Check if A→B already exists
        const existing = await graphStore.getRelationship(from, target, type);
        if (existing) {
          const existingMeta = getMeta(existing);
          if (existingMeta?.status === "validated") {
            return {
              [k.result]: t.results.alreadyValidated,
              [k.message]: t.alreadyValidated(title, target),
            };
          }
          if (existingMeta?.status === "mutual") {
            return {
              [k.result]: t.results.alreadyMutual,
              [k.message]: t.alreadyMutual(title, target),
            };
          }
        }

        // Check if B→A exists (reverse direction)
        const reverse = await graphStore.getRelationship(target, from, type);
        const reverseMeta = reverse ? getMeta(reverse) : undefined;

        if (reverse && reverseMeta && (reverseMeta.status === "proposed" || !reverseMeta.status)) {
          // Mutual confirmation! Upgrade both directions
          const mutualMeta: RelationshipMeta = {
            status: "mutual",
            declaredBy: [...new Set([...reverseMeta.declaredBy, from])],
            socialWitnesses: reverseMeta.socialWitnesses ?? [],
            typeId: type,
            customDescription: description ?? reverseMeta.customDescription,
            proposedAt: reverseMeta.proposedAt,
          };

          // Update reverse B→A
          const reverseUpdate: Partial<Relationship> = { strength: 0.6, lastInteraction: ctx.tickCount };
          setMeta(reverseUpdate, mutualMeta);
          await graphStore.updateRelationship(target, from, type, reverseUpdate);

          // Create or update A→B
          if (existing) {
            const forwardUpdate: Partial<Relationship> = { strength: 0.6, lastInteraction: ctx.tickCount };
            setMeta(forwardUpdate, mutualMeta);
            await graphStore.updateRelationship(from, target, type, forwardUpdate);
          } else {
            const newRel: Relationship = {
              from,
              to: target,
              type,
              strength: 0.6,
              since: ctx.tickCount,
              lastInteraction: ctx.tickCount,
            };
            setMeta(newRel, mutualMeta);
            await graphStore.addRelationship(newRel);
          }

          return {
            [k.result]: t.results.mutual,
            [k.message]: t.nowMutual(title, target),
            [k.type]: title,
            [k.status]: "mutual",
          };
        }

        // No reverse or reverse is already mutual/validated — just propose
        const proposedMeta: RelationshipMeta = {
          status: "proposed",
          declaredBy: [from],
          socialWitnesses: [],
          typeId: type,
          customDescription: description,
          proposedAt: ctx.tickCount,
        };

        if (existing) {
          const update: Partial<Relationship> = { strength: 0.3, lastInteraction: ctx.tickCount };
          setMeta(update, proposedMeta);
          await graphStore.updateRelationship(from, target, type, update);
        } else {
          const newRel: Relationship = {
            from,
            to: target,
            type,
            strength: 0.3,
            since: ctx.tickCount,
            lastInteraction: ctx.tickCount,
          };
          setMeta(newRel, proposedMeta);
          await graphStore.addRelationship(newRel);
        }

        return {
          [k.result]: t.results.proposed,
          [k.message]: t.nowProposed(title, target),
          [k.type]: title,
          [k.status]: "proposed",
        };
      },
    };

    // ── Tool: witness_relationship ───────────────────────────────
    const witnessRelationship: AgentTool = {
      name: "witness_relationship",
      effect: "simulated-write",
      description: t.witness,
      inputSchema: {
        type: "object",
        properties: {
          witness: { type: "string", description: t.witnessId },
          agent1: { type: "string", description: t.firstId },
          agent2: { type: "string", description: t.secondId },
          type: { type: "string", description: t.witnessedType },
        },
        required: ["witness", "agent1", "agent2", "type"],
      },
      async execute(input: unknown, ctx: WorldContext) {
        const { witness, agent1, agent2, type } = input as {
          witness: string;
          agent1: string;
          agent2: string;
          type: string;
        };

        const rel1 = await graphStore.getRelationship(agent1, agent2, type);
        const rel2 = await graphStore.getRelationship(agent2, agent1, type);
        const meta1 = rel1 ? getMeta(rel1) : undefined;
        const meta2 = rel2 ? getMeta(rel2) : undefined;

        if (!rel1 && !rel2) {
          return {
            [k.result]: t.results.none,
            [k.message]: t.noneOfType(type, agent1, agent2),
          };
        }

        // Add witness to both directions if they exist
        const addWitness = async (
          from: string,
          to: string,
          rel: Relationship,
          meta: RelationshipMeta | undefined,
        ) => {
          if (!meta) return;
          const witnesses = new Set(meta.socialWitnesses ?? []);
          witnesses.add(witness);
          const bothMutual = meta1?.status === "mutual" && meta2?.status === "mutual";

          const updatedMeta: RelationshipMeta = {
            ...meta,
            socialWitnesses: [...witnesses],
            ...(bothMutual
              ? { status: "validated" as const, validatedAt: ctx.tickCount }
              : {}),
          };

          const update: Partial<Relationship> = {
            lastInteraction: ctx.tickCount,
            ...(bothMutual ? { strength: Math.max(rel.strength, 0.8) } : {}),
          };
          setMeta(update, updatedMeta);
          await graphStore.updateRelationship(from, to, type, update);
        };

        if (rel1 && meta1) await addWitness(agent1, agent2, rel1, meta1);
        if (rel2 && meta2) await addWitness(agent2, agent1, rel2, meta2);

        const bothMutual = meta1?.status === "mutual" && meta2?.status === "mutual";
        return {
          [k.result]: bothMutual ? t.results.validated : t.results.witnessed,
          [k.message]: bothMutual
            ? t.nowValidated(titleOf(type), agent1, agent2)
            : t.witnessed(titleOf(type), agent1, agent2),
          [k.status]: bothMutual ? "validated" : (meta1?.status ?? meta2?.status ?? "proposed"),
        };
      },
    };

    // ── Tool: break_relationship ─────────────────────────────────
    const breakRelationship: AgentTool = {
      name: "break_relationship",
      effect: "simulated-write",
      description: t.break,
      inputSchema: {
        type: "object",
        properties: {
          from: { type: "string", description: t.ownId },
          target: { type: "string", description: t.otherId },
          type: { type: "string", description: t.brokenType },
          reason: { type: "string", description: t.breakReason },
        },
        required: ["from", "target", "type"],
      },
      async execute(input: unknown, ctx: WorldContext) {
        const { from, target, type, reason } = input as {
          from: string;
          target: string;
          type: string;
          reason?: string;
        };

        const existing = await graphStore.getRelationship(from, target, type);
        if (!existing) {
          return {
            [k.result]: t.results.none,
            [k.message]: t.nothingToBreak(type, target),
          };
        }

        const existingMeta = getMeta(existing);
        const brokenMeta: RelationshipMeta = {
          status: "broken",
          declaredBy: existingMeta?.declaredBy ?? [],
          socialWitnesses: existingMeta?.socialWitnesses ?? [],
          typeId: type,
          customDescription: existingMeta?.customDescription,
          proposedAt: existingMeta?.proposedAt ?? existing.since,
          brokenBy: from,
          brokenAt: ctx.tickCount,
        };

        const update: Partial<Relationship> = {
          strength: 0.1,
          lastInteraction: ctx.tickCount,
        };
        setMeta(update, brokenMeta);
        await graphStore.updateRelationship(from, target, type, update);

        return {
          [k.result]: t.results.broken,
          [k.message]: t.nowBroken(titleOf(type), target, reason),
          [k.status]: "broken",
        };
      },
    };

    // ── Tool: check_relationship_status ──────────────────────────
    const checkRelationshipStatus: AgentTool = {
      name: "check_relationship_status",
      effect: "read",
      description: t.check,
      inputSchema: {
        type: "object",
        properties: {
          agent1: { type: "string", description: t.firstId },
          agent2: { type: "string", description: t.secondId },
          type: { type: "string", description: t.checkedType },
        },
        required: ["agent1", "agent2"],
      },
      async execute(input: unknown, _ctx: WorldContext) {
        const { agent1, agent2, type } = input as {
          agent1: string;
          agent2: string;
          type?: string;
        };

        const results: Record<string, unknown>[] = [];

        const processRel = (rel: Relationship, dir: string) => {
          const meta = getMeta(rel);
          results.push({
            [k.direction]: dir,
            [k.type]: rel.type,
            [k.typeTitle]: titleOf(rel.type),
            [k.strength]: rel.strength,
            [k.status]: meta?.status ?? t.automatic,
            [k.witnesses]: meta?.socialWitnesses ?? [],
          });
        };

        if (type) {
          const r1 = await graphStore.getRelationship(agent1, agent2, type);
          const r2 = await graphStore.getRelationship(agent2, agent1, type);
          if (r1) processRel(r1, `${agent1} → ${agent2}`);
          if (r2) processRel(r2, `${agent2} → ${agent1}`);
        } else {
          // Get all relationships between the two agents
          const rels1 = await graphStore.getRelationships({ agentId: agent1 });
          const rels2 = await graphStore.getRelationships({ agentId: agent2 });
          for (const r of rels1) {
            if (r.to === agent2) processRel(r, `${agent1} → ${agent2}`);
          }
          for (const r of rels2) {
            if (r.to === agent1) processRel(r, `${agent2} → ${agent1}`);
          }
        }

        if (results.length === 0) {
          return { [k.result]: t.results.none, [k.message]: t.noneFound(agent1, agent2) };
        }

        return { [k.relationships]: results };
      },
    };

    return [
      declareRelationship,
      witnessRelationship,
      breakRelationship,
      checkRelationshipStatus,
    ];
  }

  /**
   * Seeds initial relationships into the graph store.
   * Called by createScenario after bootstrap.
   */
  async seedRelationships(
    initialRelationships: Array<{ from: string; to: string; type: string }>,
    graphStore: GraphStore,
  ): Promise<void> {
    for (const { from, to, type } of initialRelationships) {
      const meta: RelationshipMeta = {
        status: "validated",
        declaredBy: [from, to],
        socialWitnesses: [],
        typeId: type,
        proposedAt: 0,
        validatedAt: 0,
      };

      const rel: Relationship = {
        from,
        to,
        type,
        strength: 0.8,
        since: 0,
        lastInteraction: 0,
      };
      setMeta(rel, meta);
      await graphStore.addRelationship(rel);
    }
  }
}
