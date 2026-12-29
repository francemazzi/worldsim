import { WorldEngine } from "../engine/WorldEngine.js";
import type { LLMAdapterFactory } from "../llm/LLMAdapterPool.js";
import { ConsoleLoggerPlugin } from "../plugins/built-in/ConsoleLoggerPlugin.js";
import { FiniteResourcesPlugin } from "../plugins/built-in/FiniteResourcesPlugin.js";
import { LifeSkillsPlugin } from "../plugins/built-in/LifeSkillsPlugin.js";
import { MovementPlugin } from "../plugins/built-in/MovementPlugin.js";
import { RealWorldToolsPlugin } from "../plugins/built-in/RealWorldToolsPlugin.js";
import { RelationshipPlugin } from "../plugins/built-in/RelationshipPlugin.js";
import { reportGeneratorPlugin } from "../plugins/built-in/ReportGeneratorPlugin.js";
import { InMemoryGraphStore } from "../stores/InMemoryGraphStore.js";
import { InMemoryMemoryStore } from "../stores/InMemoryMemoryStore.js";
import type { SimulationReport } from "../types/ReportTypes.js";
import type { ScenarioConfig, ScenarioPlan } from "../types/ScenarioTypes.js";
import type { LLMConfig, WorldConfig } from "../types/WorldTypes.js";
import { compileScenario } from "./compileScenario.js";

export interface ScenarioResult {
  engine: WorldEngine;
  getReport: () => SimulationReport | null;
  memoryStore: InMemoryMemoryStore;
  graphStore: InMemoryGraphStore;
}

export interface CreateScenarioOptions {
  /** Another provider, or a fake model. */
  adapterFactory?: LLMAdapterFactory | undefined;
  /** Engine settings that are not part of the experiment, such as concurrency. They win over the plan. */
  engine?: Partial<Omit<WorldConfig, "memoryStore" | "graphStore">> | undefined;
  /** Fetch the current weather even if the scenario has a recording. Default: false. */
  liveData?: boolean | undefined;
  /** Print every action. Default: true. */
  log?: boolean | undefined;
}

/** Builds the world of a plan. Add your own plugins to the engine, then call `engine.start()`. */
export function createScenario(
  plan: ScenarioPlan,
  llm: LLMConfig,
  options: CreateScenarioOptions = {},
): ScenarioResult {
  for (const warning of plan.warnings) console.warn(`[Scenario "${plan.name}"] ${warning}`);
  const memoryStore = new InMemoryMemoryStore();
  const graphStore = new InMemoryGraphStore();

  const engine = new WorldEngine({
    worldId: plan.name,
    maxTicks: plan.maxTicks,
    tickIntervalMs: plan.tickIntervalMs,
    tickMinutes: plan.tickMinutes,
    llm,
    adapterFactory: options.adapterFactory,
    rulesPath: plan.rules,
    locale: plan.locale,
    interaction: plan.interaction,
    governance: plan.governance,
    ...options.engine,
    memoryStore,
    graphStore,
  });

  // Copied, because interventions change the state of entities and a plan can be run again.
  for (const entity of plan.entities) engine.addEntity({ ...entity });

  if (options.log ?? true) engine.use(ConsoleLoggerPlugin);
  for (const plugin of plan.plugins) {
    switch (plugin.name) {
      case "relationships": {
        const relationships = new RelationshipPlugin({ graphStore, customTypes: plugin.types });
        engine.use(relationships);
        if (plan.relationships.length > 0) {
          engine.beforeStart(() => relationships.seedRelationships(plan.relationships, graphStore));
        }
        break;
      }
      case "life-skills":
        engine.use(new LifeSkillsPlugin(plugin.categories));
        break;
      case "real-world-tools":
        engine.use(new RealWorldToolsPlugin({ dataSources: plugin.dataSources, live: options.liveData }));
        break;
      case "movement":
        engine.use(movementPlugin(engine, plan));
        break;
      case "finite-resources":
        engine.use(new FiniteResourcesPlugin());
        break;
    }
  }
  const report = reportGeneratorPlugin({ engine });
  engine.use(report.plugin);

  for (const agent of plan.agents) engine.addAgent(agent);
  engine.ensureNeedsSatisfier();
  for (const intervention of plan.interventions) engine.intervene(intervention);

  return { engine, getReport: () => report.getReport(), memoryStore, graphStore };
}

function movementPlugin(engine: WorldEngine, plan: ScenarioPlan): MovementPlugin {
  const locationIndex = engine.getLocationIndex();
  const plugin = new MovementPlugin(locationIndex);
  for (const { id, profile } of plan.agents) {
    if (profile?.location?.current) locationIndex.update(id, profile.location.current);
    if (profile?.location?.home) plugin.registerHome(id, profile.location.home);
  }
  return plugin;
}

/** Compiles a scenario and builds its world. Relative paths start from `baseDir`, by default the working directory. */
export function loadScenario(
  scenario: ScenarioConfig,
  llm: LLMConfig,
  options: CreateScenarioOptions & { baseDir?: string | undefined } = {},
): ScenarioResult {
  return createScenario(compileScenario(scenario, { baseDir: options.baseDir }), llm, options);
}
