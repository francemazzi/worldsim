import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { z } from "zod";
import { parseIntervention, scenarioInterventions } from "../engine/interventions.js";
import { isLimited, resourceProblems } from "../plugins/built-in/FiniteResourcesPlugin.js";
import { LOCALES } from "../prompts/locale.js";
import type { ScenarioConfig, ScenarioPlan, ScenarioPluginPlan } from "../types/ScenarioTypes.js";

export interface CompileScenarioOptions {
  /** Folder that relative paths start from. Default: the working directory. */
  baseDir?: string | undefined;
  /** Set to false to skip the checks on IDs, ticks and files, for a scenario you complete in code. */
  validate?: boolean | undefined;
}

/** Lists everything that is wrong with a scenario, not only the first problem. */
export class ScenarioError extends Error {
  constructor(name: string, readonly problems: string[]) {
    super(`Scenario "${name}" is not valid:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    this.name = "ScenarioError";
  }
}

const id = z.string().min(1);
const point = z.looseObject({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) });
const paths = z.array(id).optional();
/** Read by the engine, which has its own checks. Listed so that a field nobody reads can be noticed. */
const engineField = z.unknown().optional();

const AgentSchema = z.looseObject({
  id,
  role: z.enum(["person", "control"]),
  name: z.string().min(1),
  iterationsPerTick: z.number().int().positive().optional(),
  systemPrompt: z.string().optional(),
  profile: z.looseObject({
    name: z.string().optional(),
    personality: z.array(z.string()).default([]),
    goals: z.array(z.string()).default([]),
    location: z.looseObject({ home: point.optional(), current: point.optional() }).optional(),
  }).optional(),
  relationships: z.array(z.looseObject({ target: id, type: id })).optional(),
  description: engineField, tools: engineField, initialState: engineField, toolNames: engineField,
  schedule: engineField, tokenBudget: engineField, llm: engineField, neighborhood: engineField,
  alwaysThink: engineField, initiativeInterval: engineField, thinkingDelayMs: engineField, llmTier: engineField, mcp: engineField,
  senses: engineField, attention: engineField, needs: engineField,
});

const ScenarioSchema = z.looseObject({
  name: z.string().min(1),
  description: z.string().optional(),
  maxTicks: z.number().int().positive().default(30),
  tickIntervalMs: z.number().nonnegative().default(2000),
  tickMinutes: z.number().positive().optional(),
  agents: z.array(AgentSchema).min(1),
  rules: z.strictObject({ json: paths, pdf: paths }).optional(),
  dataSources: z.looseObject({
    weather: z.looseObject({ recording: id.optional() }).optional(),
  }).optional(),
  trigger: z.strictObject({
    atTick: z.number().int().min(1),
    announcement: z.string().optional(),
    addRules: paths,
  }).optional(),
  interventions: z.array(z.unknown()).optional(),
  lifeSkills: z.array(z.string()).optional(),
  relationshipTypes: z.array(z.looseObject({ id, title: z.string(), description: z.string() })).optional(),
  initialRelationships: z.array(z.strictObject({ from: id, to: id, type: id })).optional(),
  locale: z.enum(LOCALES).optional(),
  interaction: z.looseObject({}).optional(),
  governance: z.strictObject({ mode: z.enum(["observe", "enforce"]).optional() }).optional(),
  entities: z.array(z.looseObject({
    id, kind: id, position: point.optional(),
    affordances: z.array(z.looseObject({ verb: id })).optional(),
  })).optional(),
});

/** Checks a scenario and turns it into the plan that every runner executes. */
export function compileScenario(
  input: ScenarioConfig | unknown,
  { baseDir = process.cwd(), validate = true }: CompileScenarioOptions = {},
): ScenarioPlan {
  const rawName = (input as { name?: unknown } | null)?.name;
  const name = typeof rawName === "string" && rawName ? rawName : "(no name)";
  const parsed = ScenarioSchema.safeParse(input);
  if (!parsed.success) {
    throw new ScenarioError(name, parsed.error.issues.map((issue) =>
      (issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message)));
  }
  const scenario = parsed.data as unknown as ScenarioConfig & { maxTicks: number; tickIntervalMs: number };
  const inScenario = (path: string): string => resolve(baseDir, path);

  const problems: string[] = [];
  const interventions = scenarioInterventions(scenario, inScenario).flatMap((declared) => {
    try {
      const intervention = parseIntervention(declared);
      return [{ ...intervention, atTick: intervention.atTick ?? 1 }];
    } catch (error) {
      problems.push((error as Error).message);
      return [];
    }
  }).sort((a, b) => a.atTick - b.atTick);

  const plan: ScenarioPlan = {
    version: 1,
    name: scenario.name,
    ...(scenario.description ? { description: scenario.description } : {}),
    maxTicks: scenario.maxTicks,
    tickIntervalMs: scenario.tickIntervalMs,
    ...(scenario.tickMinutes ? { tickMinutes: scenario.tickMinutes } : {}),
    rules: {
      json: (scenario.rules?.json ?? []).map(inScenario),
      pdf: (scenario.rules?.pdf ?? []).map(inScenario),
    },
    agents: scenario.agents.map((agent) => (
      agent.profile ? { ...agent, profile: { ...agent.profile, name: agent.profile.name ?? agent.name } } : agent
    )),
    entities: scenario.entities ?? [],
    relationships: scenario.initialRelationships ?? [],
    plugins: plugins(scenario, inScenario),
    interventions,
    ...(scenario.locale ? { locale: scenario.locale } : {}),
    ...(scenario.interaction ? { interaction: scenario.interaction } : {}),
    ...(scenario.governance ? { governance: scenario.governance } : {}),
    warnings: [
      ...unread(ScenarioSchema, scenario, "The scenario"),
      ...scenario.agents.flatMap((agent) => unread(AgentSchema, agent, `Agent "${agent.id}"`)),
    ],
  };
  if (validate) problems.push(...check(plan));
  if (problems.length > 0) throw new ScenarioError(name, problems);
  return plan;
}

/** Compiles a scenario file. Its paths start from its own folder. */
export function compileScenarioFile(path: string, options: Omit<CompileScenarioOptions, "baseDir"> = {}): ScenarioPlan {
  const file = resolve(path);
  let scenario: unknown;
  try {
    scenario = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Could not read the scenario ${file}: ${(error as Error).message}`, { cause: error });
  }
  return compileScenario(scenario, { ...options, baseDir: dirname(file) });
}

function plugins(scenario: ScenarioConfig, inScenario: (path: string) => string): ScenarioPluginPlan[] {
  const { dataSources, lifeSkills, relationshipTypes, agents } = scenario;
  const weather = dataSources?.weather;
  return [
    { name: "relationships", types: relationshipTypes ?? [] },
    ...(lifeSkills?.length ? [{ name: "life-skills" as const, categories: lifeSkills }] : []),
    ...(dataSources ? [{
      name: "real-world-tools" as const,
      dataSources: weather?.recording
        ? { ...dataSources, weather: { ...weather, recording: inScenario(weather.recording) } }
        : dataSources,
    }] : []),
    ...(agents.some((agent) => agent.profile?.location) ? [{ name: "movement" as const }] : []),
    ...((scenario.entities ?? []).some(isLimited) ? [{ name: "finite-resources" as const }] : []),
  ];
}

function check(plan: ScenarioPlan): string[] {
  const agents = new Set(plan.agents.map((agent) => agent.id));
  const persons = new Set(plan.agents.filter((agent) => agent.role === "person").map((agent) => agent.id));
  const entities = new Set(plan.entities.map((entity) => entity.id));
  const problems = [
    ...duplicates(plan.agents).map((dup) => `Agent id "${dup}" is used more than once.`),
    ...duplicates(plan.entities).map((dup) => `Entity id "${dup}" is used more than once.`),
    ...resourceProblems(plan.entities),
    ...duplicates(plan.interventions).map((dup) => `Intervention id "${dup}" is used more than once.`),
  ];
  for (const { from, to, type } of plan.relationships) {
    for (const end of new Set([from, to])) {
      if (!agents.has(end)) problems.push(`Relationship "${type}" from "${from}" to "${to}": there is no agent "${end}".`);
    }
  }
  for (const agent of plan.agents) {
    const { relationships = [] } = agent as { relationships?: { target: string }[] };
    for (const { target } of relationships) {
      if (!agents.has(target)) problems.push(`Agent "${agent.id}" has a relationship with "${target}", who does not exist.`);
    }
  }
  for (const { id: name, atTick, privateMessage, entityState, rulesPatch } of plan.interventions) {
    if (atTick > plan.maxTicks) {
      problems.push(`Intervention "${name}" is set for tick ${atTick}, but the run ends at tick ${plan.maxTicks}.`);
    }
    for (const to of privateMessage?.to ?? []) {
      if (!persons.has(to)) problems.push(`Intervention "${name}" is addressed to "${to}", who is not a person agent.`);
    }
    for (const entity of Object.keys(entityState ?? {})) {
      if (!entities.has(entity)) problems.push(`Intervention "${name}" changes entity "${entity}", which does not exist.`);
    }
    problems.push(...missing(rulesPatch?.json ?? [], `Intervention "${name}": rules file`));
  }
  problems.push(...missing([...plan.rules.json, ...plan.rules.pdf], "Rules file"));
  for (const plugin of plan.plugins) {
    if (plugin.name !== "real-world-tools") continue;
    const recording = plugin.dataSources.weather?.recording;
    if (recording) problems.push(...missing([recording], "Weather recording"));
  }
  return problems;
}

function duplicates(items: { id: string }[]): string[] {
  const ids = items.map((item) => item.id);
  return [...new Set(ids.filter((item, i) => ids.indexOf(item) !== i))];
}

/** Patterns are left to the engine, which expands them. */
function missing(files: string[], what: string): string[] {
  return files.filter((file) => !file.includes("*") && !existsSync(file)).map((file) => `${what} not found: ${file}`);
}

function unread(schema: { shape: object }, value: object, owner: string): string[] {
  const unknown = Object.keys(value).filter((key) => !(key in schema.shape) && !key.startsWith("$"));
  return unknown.length > 0 ? [`${owner} has fields that nothing reads: ${unknown.join(", ")}.`] : [];
}
