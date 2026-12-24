import { loadOptionalDriver } from "../optionalDriver.js";

/** Builds the Drizzle tables on demand, so that importing this module does not load `drizzle-orm`. */
export function createSchema() {
  const {
    pgTable,
    text,
    timestamp,
    integer,
    real,
    jsonb,
    index,
    primaryKey,
  } = loadOptionalDriver<typeof import("drizzle-orm/pg-core")>("drizzle-orm/pg-core", "PgPersistenceStore");

  const agentConfigs = pgTable(
    "agent_configs",
    {
      id: text("id").notNull(),
      worldId: text("world_id").notNull(),
      config: jsonb("config").notNull(),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      primaryKey({ columns: [table.id, table.worldId] }),
    ],
  );

  const memoryEntries = pgTable(
    "memory_entries",
    {
      id: text("id").primaryKey(),
      agentId: text("agent_id").notNull(),
      worldId: text("world_id").notNull(),
      tick: integer("tick").notNull(),
      type: text("type").notNull(),
      content: text("content").notNull(),
      metadata: jsonb("metadata"),
      importance: real("importance"),
      timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
    },
    (table) => [
      index("idx_memory_agent_world_ts").on(
        table.agentId,
        table.worldId,
        table.timestamp,
      ),
      index("idx_memory_agent_importance").on(
        table.agentId,
        table.worldId,
        table.importance,
      ),
    ],
  );

  const stateSnapshots = pgTable(
    "state_snapshots",
    {
      id: text("id").primaryKey(),
      agentId: text("agent_id").notNull(),
      worldId: text("world_id").notNull(),
      tick: integer("tick").notNull(),
      state: jsonb("state").notNull(),
      timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
    },
    (table) => [
      index("idx_state_agent_world_tick").on(
        table.agentId,
        table.worldId,
        table.tick,
      ),
    ],
  );

  const conversations = pgTable(
    "conversations",
    {
      id: text("id").primaryKey(),
      worldId: text("world_id").notNull(),
      tick: integer("tick").notNull(),
      fromAgentId: text("from_agent_id").notNull(),
      toAgentId: text("to_agent_id"),
      content: text("content").notNull(),
      metadata: jsonb("metadata"),
      timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
    },
    (table) => [
      index("idx_conv_world_tick").on(table.worldId, table.tick),
      index("idx_conv_agent_ts").on(table.fromAgentId, table.timestamp),
    ],
  );

  const consolidatedKnowledge = pgTable(
    "consolidated_knowledge",
    {
      id: text("id").primaryKey(),
      agentId: text("agent_id").notNull(),
      worldId: text("world_id").notNull(),
      summary: text("summary").notNull(),
      sourceMemoryIds: jsonb("source_memory_ids").notNull(),
      importance: real("importance").notNull(),
      category: text("category"),
      createdAt: timestamp("created_at", { withTimezone: true })
        .notNull()
        .defaultNow(),
    },
    (table) => [
      index("idx_knowledge_agent_world").on(
        table.agentId,
        table.worldId,
        table.importance,
      ),
    ],
  );

  const relationships = pgTable(
    "relationships",
    {
      worldId: text("world_id").notNull().default("legacy-default"),
      fromAgent: text("from_agent").notNull(),
      toAgent: text("to_agent").notNull(),
      type: text("type").notNull(),
      strength: real("strength").notNull(),
      since: integer("since").notNull(),
      lastInteraction: integer("last_interaction"),
      metadata: jsonb("metadata"),
    },
    (table) => [
      primaryKey({ columns: [table.worldId, table.fromAgent, table.toAgent, table.type] }),
      index("idx_relationships_world").on(table.worldId, table.fromAgent, table.toAgent),
    ],
  );

  const privacyConsents = pgTable(
    "privacy_consents",
    {
      id: text("id").primaryKey(),
      worldId: text("world_id").notNull(),
      subjectId: text("subject_id").notNull(),
      category: text("category").notNull(),
      regulatoryProfile: text("regulatory_profile").notNull(),
      policyVersion: text("policy_version").notNull(),
      status: text("status").notNull(),
      source: text("source"),
      createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
      updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    },
    (table) => [
      index("idx_privacy_consents_world_subject").on(table.worldId, table.subjectId),
      index("idx_privacy_consents_lookup").on(
        table.worldId,
        table.subjectId,
        table.category,
        table.status,
      ),
    ],
  );

  const privacyPolicyAudits = pgTable(
    "privacy_policy_audits",
    {
      id: text("id").primaryKey(),
      worldId: text("world_id").notNull(),
      agentId: text("agent_id").notNull(),
      category: text("category").notNull(),
      decision: text("decision").notNull(),
      reasonCode: text("reason_code").notNull(),
      tick: integer("tick").notNull(),
      policyVersion: text("policy_version"),
      details: jsonb("details"),
      timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
    },
    (table) => [
      index("idx_privacy_audits_world_tick").on(table.worldId, table.tick),
      index("idx_privacy_audits_agent").on(table.worldId, table.agentId, table.timestamp),
    ],
  );

  return {
    agentConfigs,
    memoryEntries,
    stateSnapshots,
    conversations,
    consolidatedKnowledge,
    relationships,
    privacyConsents,
    privacyPolicyAudits,
  };
}
