import { WorldEngine } from "../engine/WorldEngine.js";
import { InMemoryMemoryStore } from "../stores/InMemoryMemoryStore.js";
import { InMemoryGraphStore } from "../stores/InMemoryGraphStore.js";
import { ConsoleLoggerPlugin } from "../plugins/built-in/ConsoleLoggerPlugin.js";
import { reportGeneratorPlugin } from "../plugins/built-in/ReportGeneratorPlugin.js";
import { RealWorldToolsPlugin, type RealWorldDataSources } from "../plugins/built-in/RealWorldToolsPlugin.js";
import { RelationshipPlugin } from "../plugins/built-in/RelationshipPlugin.js";
import { MovementPlugin } from "../plugins/built-in/MovementPlugin.js";
import type { RelationshipTypeDefinition } from "../types/GraphTypes.js";
import type { LocationConfig } from "../types/LocationTypes.js";
import type { GovernanceConfig } from "../types/GovernanceTypes.js";
import type { LLMConfig, InteractionConfig } from "../types/WorldTypes.js";
import type { SimulationReport } from "../types/ReportTypes.js";
import type { SenseConfig, AttentionConfig } from "../types/PerceptionTypes.js";
import type { NeedsState } from "../types/NeedsTypes.js";
import type { Entity } from "../types/EntityTypes.js";
import type { WorldIntervention } from "../types/InterventionTypes.js";
import type { LLMAdapterFactory } from "../llm/LLMAdapterPool.js";
import { scenarioInterventions, type ScenarioTrigger } from "../engine/interventions.js";

export interface ScenarioConfig {
  name: string;
  description?: string;
  maxTicks?: number;
  tickIntervalMs?: number;
  agents: ScenarioAgentConfig[];
  rules?: { json?: string[]; pdf?: string[] };
  dataSources?: RealWorldDataSources;
  /** An announcement to everyone and new rules at one tick. See `interventions` for more. */
  trigger?: ScenarioTrigger;
  /** What happens to the world during the run. Rule paths are relative to the working directory. */
  interventions?: WorldIntervention[];
  /** Custom relationship type definitions for this scenario */
  relationshipTypes?: RelationshipTypeDefinition[];
  /** Pre-established relationships seeded at tick 0 as validated */
  initialRelationships?: Array<{
    from: string;
    to: string;
    type: string;
  }>;
  /** Realistic-Simulation primitives toggle (Phase 1+). */
  interaction?: InteractionConfig;
  /** Whether a control agent only records its verdicts (`observe`, the default) or decides (`enforce`). */
  governance?: Pick<GovernanceConfig, "mode">;
  /** Non-agent entities (objects, animals, signals) seeded at bootstrap. */
  entities?: Entity[];
}

export interface ScenarioAgentConfig {
  id: string;
  role: "person" | "control";
  name: string;
  iterationsPerTick?: number;
  systemPrompt?: string;
  profile?: {
    name: string;
    age?: number;
    profession?: string;
    personality: string[];
    goals: string[];
    backstory?: string;
    skills?: string[];
    location?: LocationConfig;
  };
  /** Relationships declared as part of this agent's identity */
  relationships?: Array<{
    target: string;
    type: string;
    description?: string;
  }>;
  /** Realistic-Simulation: per-channel sensory configuration. */
  senses?: SenseConfig[];
  /** Realistic-Simulation: attention/salience tuning. */
  attention?: AttentionConfig;
  /** Realistic-Simulation: initial drives/needs. */
  needs?: NeedsState;
}

export interface ScenarioResult {
  engine: WorldEngine;
  getReport: () => SimulationReport | null;
  memoryStore: InMemoryMemoryStore;
  graphStore: InMemoryGraphStore;
}

/**
 * Creates a WorldEngine from a declarative scenario configuration.
 * Pass an `adapterFactory` to run it with another provider or a fake model.
 */
export function loadScenario(
  scenario: ScenarioConfig,
  llmConfig: LLMConfig,
  options: { adapterFactory?: LLMAdapterFactory | undefined } = {},
): ScenarioResult {
  const memoryStore = new InMemoryMemoryStore();
  const graphStore = new InMemoryGraphStore();

  const engine = new WorldEngine({
    worldId: scenario.name,
    maxTicks: scenario.maxTicks ?? 30,
    tickIntervalMs: scenario.tickIntervalMs ?? 2000,
    llm: llmConfig,
    adapterFactory: options.adapterFactory,
    rulesPath: scenario.rules,
    memoryStore,
    graphStore,
    ...(scenario.interaction ? { interaction: scenario.interaction } : {}),
    ...(scenario.governance ? { governance: scenario.governance } : {}),
  });

  if (scenario.entities && scenario.entities.length > 0) {
    for (const entity of scenario.entities) {
      engine.addEntity(entity);
    }
  }

  engine.use(ConsoleLoggerPlugin);

  // Register relationship plugin (always active — provides relationship tools)
  const relationshipPlugin = new RelationshipPlugin({
    graphStore,
    customTypes: scenario.relationshipTypes,
  });
  engine.use(relationshipPlugin);

  // Register real-world tools if data sources are configured
  if (scenario.dataSources) {
    engine.use(new RealWorldToolsPlugin({ dataSources: scenario.dataSources }));
  }

  // Register movement plugin if any agent has location
  const hasLocations = scenario.agents.some((a) => a.profile?.location);
  if (hasLocations) {
    const locationIndex = engine.getLocationIndex();
    const movementPlugin = new MovementPlugin(locationIndex);

    for (const agent of scenario.agents) {
      const loc = agent.profile?.location;
      if (loc?.current) {
        locationIndex.update(agent.id, loc.current);
      }
      if (loc?.home) {
        movementPlugin.registerHome(agent.id, loc.home);
      }
    }

    engine.use(movementPlugin);
  }

  const report = reportGeneratorPlugin({ engine });
  engine.use(report.plugin);

  for (const agent of scenario.agents) {
    engine.addAgent(agent);
  }

  engine.ensureNeedsSatisfier();

  // Seed initial relationships as validated (strength 0.8, status "validated")
  const seeds = scenario.initialRelationships ?? [];
  if (seeds.length > 0) {
    engine.beforeStart(() => relationshipPlugin.seedRelationships(seeds, graphStore));
  }

  for (const intervention of scenarioInterventions(scenario)) {
    engine.intervene(intervention);
  }

  return {
    engine,
    getReport: () => report.getReport(),
    memoryStore,
    graphStore,
  };
}
