import { realpath } from "node:fs/promises";
import { extname, isAbsolute, relative } from "node:path";
import { resolveGlobs } from "../rules/RulesLoader.js";
import type { WorldIntervention } from "../types/InterventionTypes.js";
import type { ScenarioAgentConfig, ScenarioConfig } from "../types/ScenarioTypes.js";

/** A scenario or model setting that a caller of the Studio API may not send. */
export class CallerScenarioError extends Error {}

/**
 * Agent settings a caller may send. Left out on purpose: `llm`, which would redirect the host's
 * provider key, and `mcp`, which starts programs on the host. New settings are refused until
 * someone decides they are safe.
 */
const AGENT_FIELDS: ReadonlySet<string> = new Set([
  "id", "role", "name", "description", "iterationsPerTick", "systemPrompt", "profile", "initialState",
  "toolNames", "schedule", "tokenBudget", "neighborhood", "alwaysThink", "initiativeInterval", "thinkingDelayMs", "llmTier",
  "relationships", "senses", "attention", "needs",
]);

/**
 * Validates a scenario received over HTTP. Unlike a preset, which comes from the person who runs
 * Studio, it must not gain access to the host's credentials, programs or files.
 */
export async function checkCallerScenario(input: unknown): Promise<ScenarioConfig> {
  if (!isRecord(input) || typeof input.name !== "string" || !Array.isArray(input.agents)) {
    throw new CallerScenarioError("A scenario needs a name and a list of agents.");
  }
  for (const agent of input.agents as unknown[]) {
    if (!isRecord(agent) || typeof agent.id !== "string") {
      throw new CallerScenarioError("Every agent needs an id.");
    }
    const refused = Object.keys(agent).filter((field) => !AGENT_FIELDS.has(field));
    if (refused.length > 0) {
      throw new CallerScenarioError(
        `Agent settings not accepted through Studio: ${refused.join(", ")}. Set them in code instead.`,
      );
    }
  }
  const scenario: ScenarioConfig = {
    ...(input as Omit<ScenarioConfig, "agents">),
    name: input.name,
    agents: input.agents as ScenarioAgentConfig[],
  };
  if (input.rules !== undefined) scenario.rules = await checkRuleFiles(input.rules);
  // Interventions load rule files too.
  if (scenario.trigger?.addRules !== undefined) {
    const { json } = await checkRuleFiles({ json: scenario.trigger.addRules });
    scenario.trigger = { ...scenario.trigger, addRules: json! };
  }
  const recording = scenario.dataSources?.weather?.recording;
  if (recording !== undefined) {
    const { json } = await checkRuleFiles({ json: [recording] });
    scenario.dataSources = { ...scenario.dataSources, weather: { ...scenario.dataSources!.weather!, recording: json![0] } };
  }
  if (input.interventions !== undefined) {
    if (!Array.isArray(input.interventions)) {
      throw new CallerScenarioError("interventions must be a list.");
    }
    scenario.interventions = await Promise.all(
      (input.interventions as WorldIntervention[]).map(async (intervention) => {
        const files = intervention?.rulesPatch?.json;
        if (files === undefined) return intervention;
        const { json } = await checkRuleFiles({ json: files });
        return { ...intervention, rulesPatch: { ...intervention.rulesPatch, json } };
      }),
    );
  }
  return scenario;
}

/** Limits rule files to `.json` and `.pdf` files inside the folder Studio was started from. */
async function checkRuleFiles(rules: unknown): Promise<{ json?: string[]; pdf?: string[] }> {
  if (!isRecord(rules)) throw new CallerScenarioError("rules must list json or pdf files.");
  const root = await realpath(process.cwd());
  const checked: { json?: string[]; pdf?: string[] } = {};
  for (const kind of ["json", "pdf"] as const) {
    const patterns = rules[kind];
    if (patterns === undefined) continue;
    if (!Array.isArray(patterns) || !patterns.every((pattern) => typeof pattern === "string")) {
      throw new CallerScenarioError(`rules.${kind} must be a list of paths.`);
    }
    // The same answer for missing and forbidden files, so that it says nothing about the disk.
    const refusal = new CallerScenarioError(
      `rules.${kind} must point to existing .${kind} files inside the folder Studio was started from.`,
    );
    if (patterns.some((pattern) => isAbsolute(pattern) || pattern.split(/[\\/]/).includes(".."))) throw refusal;
    checked[kind] = await Promise.all(
      (await resolveGlobs(patterns)).map(async (file) => {
        const real = await realpath(file).catch(() => null);
        if (real === null || extname(real).toLowerCase() !== `.${kind}` || !isInside(root, real)) throw refusal;
        return real;
      }),
    );
  }
  return checked;
}

function isInside(root: string, file: string): boolean {
  const path = relative(root, file);
  return path !== "" && !isAbsolute(path) && path.split(/[\\/]/)[0] !== "..";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
