import type { Locale } from "./LocaleTypes.js";
import type { SkillCategory } from "../plugins/built-in/LifeSkillsPlugin.js";
import type { RealWorldDataSources } from "../plugins/built-in/RealWorldToolsPlugin.js";
import type { ScenarioTrigger } from "../engine/interventions.js";
import type { AgentConfig } from "./AgentTypes.js";
import type { Entity } from "./EntityTypes.js";
import type { GovernanceConfig } from "./GovernanceTypes.js";
import type { RelationshipTypeDefinition } from "./GraphTypes.js";
import type { WorldIntervention } from "./InterventionTypes.js";
import type { LocationConfig } from "./LocationTypes.js";
import type { NeedsState } from "./NeedsTypes.js";
import type { AttentionConfig, SenseConfig } from "./PerceptionTypes.js";
import type { InteractionConfig } from "./WorldTypes.js";

export interface ScenarioConfig {
  name: string;
  description?: string;
  maxTicks?: number;
  tickIntervalMs?: number;
  /** Minutes that pass in the world during a tick. Default: 1. */
  tickMinutes?: number;
  agents: ScenarioAgentConfig[];
  /** Rule files. Relative paths start from the folder of the scenario. */
  rules?: { json?: string[]; pdf?: string[] };
  dataSources?: RealWorldDataSources;
  /** An announcement to everyone and new rules at one tick. See `interventions` for more. */
  trigger?: ScenarioTrigger;
  /** What happens to the world during the run. */
  interventions?: WorldIntervention[];
  /** Skills whose tools the agents get, such as `"farming"`. */
  lifeSkills?: SkillCategory[];
  /** Custom relationship type definitions for this scenario */
  relationshipTypes?: RelationshipTypeDefinition[];
  /** Pre-established relationships seeded at tick 0 as validated */
  initialRelationships?: Array<{
    from: string;
    to: string;
    type: string;
  }>;
  /** The language of the built-in prompts and tools. Default "en". */
  locale?: Locale;
  /** Realistic-Simulation primitives toggle (Phase 1+). */
  interaction?: InteractionConfig;
  /** Whether a control agent decides (`enforce`, the default) or only records its verdicts (`observe`). */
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
  /** After how many quiet ticks the agent thinks on its own initiative. */
  initiativeInterval?: number;
}

/** A plugin that the scenario needs, with its settings. */
export type ScenarioPluginPlan =
  | { name: "relationships"; types: RelationshipTypeDefinition[] }
  | { name: "life-skills"; categories: SkillCategory[] }
  | { name: "real-world-tools"; dataSources: RealWorldDataSources }
  | { name: "movement" }
  /** When an entity has an affordance with `consumes`. */
  | { name: "finite-resources" };

/**
 * A checked scenario, ready to run: every path is absolute and every default is written out. The
 * same scenario gives the same plan whoever runs it.
 */
export interface ScenarioPlan {
  /** Version of this format. */
  version: 1;
  name: string;
  description?: string | undefined;
  maxTicks: number;
  tickIntervalMs: number;
  tickMinutes?: number | undefined;
  rules: { json: string[]; pdf: string[] };
  agents: AgentConfig[];
  entities: Entity[];
  relationships: { from: string; to: string; type: string }[];
  plugins: ScenarioPluginPlan[];
  /** In the order they are applied, each with its tick. A `trigger` is one of them. */
  interventions: (WorldIntervention & { atTick: number })[];
  locale?: Locale | undefined;
  interaction?: InteractionConfig | undefined;
  governance?: Pick<GovernanceConfig, "mode"> | undefined;
  /** Things that are probably mistakes, such as a field nobody reads. */
  warnings: string[];
}
