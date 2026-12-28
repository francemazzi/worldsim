import { z } from "zod";
import { RuleSchema } from "../rules/RulesSchema.js";
import type { WorldIntervention } from "../types/InterventionTypes.js";

const PHYSICAL_CHANNELS: ReadonlySet<string> = new Set(["sound", "sight", "smell", "touch"]);

const InterventionSchema = z.strictObject({
  id: z.string().min(1),
  atTick: z.number().int().min(1).optional(),
  cause: z.string().optional(),
  privateMessage: z.strictObject({
    to: z.array(z.string().min(1)).min(1),
    text: z.string().min(1),
    from: z.string().min(1).optional(),
  }).optional(),
  publicEvent: z.strictObject({
    text: z.string().min(1),
    from: z.string().min(1).optional(),
    channel: z.enum(["sound", "sight", "smell", "touch", "signal", "event"]).optional(),
    position: z.looseObject({ latitude: z.number(), longitude: z.number() }).optional(),
    rangeKm: z.number().positive().optional(),
    intensity: z.number().min(0).max(1).optional(),
  }).refine(
    (event) => !event.channel || !PHYSICAL_CHANNELS.has(event.channel) || event.position,
    "a sound, sight, smell or touch needs a position",
  ).optional(),
  entityState: z.record(z.string().min(1), z.record(z.string(), z.unknown())).refine(
    (patch) => Object.keys(patch).length > 0,
    "it changes no entity",
  ).optional(),
  rulesPatch: z.strictObject({
    add: z.array(RuleSchema).optional(),
    json: z.array(z.string().min(1)).optional(),
    remove: z.array(z.string().min(1)).optional(),
  }).refine(
    (patch) => patch.add?.length || patch.json?.length || patch.remove?.length,
    "it changes no rule",
  ).optional(),
}).refine(
  (intervention) =>
    intervention.privateMessage || intervention.publicEvent || intervention.entityState || intervention.rulesPatch,
  "it needs a privateMessage, a publicEvent, an entityState or a rulesPatch",
);

/** Checks what does not depend on the world, and returns a copy. */
export function parseIntervention(input: unknown): WorldIntervention {
  const result = InterventionSchema.safeParse(input);
  if (result.success) return result.data;
  const id = (input as { id?: unknown } | null)?.id;
  const problems = result.error.issues.map((issue) =>
    issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message);
  throw new Error(`Invalid intervention${typeof id === "string" ? ` "${id}"` : ""}: ${problems.join("; ")}`);
}

/** The original way to declare a shock in a scenario: an announcement to everyone and new rules. */
export interface ScenarioTrigger {
  atTick: number;
  addRules?: string[] | undefined;
  announcement?: string | undefined;
}

/**
 * Interventions declared by a scenario, with its `trigger` converted to one named
 * `"trigger"`. `resolvePath` turns the rule paths of the scenario into real paths.
 */
export function scenarioInterventions(
  scenario: { trigger?: ScenarioTrigger | undefined; interventions?: WorldIntervention[] | undefined },
  resolvePath: (path: string) => string = (path) => path,
): WorldIntervention[] {
  const declared = (scenario.interventions ?? []).map((intervention) =>
    intervention.rulesPatch?.json
      ? {
          ...intervention,
          rulesPatch: { ...intervention.rulesPatch, json: intervention.rulesPatch.json.map(resolvePath) },
        }
      : intervention);
  const { trigger } = scenario;
  if (!trigger || (!trigger.announcement && !trigger.addRules?.length)) return declared;
  return [
    {
      id: "trigger",
      atTick: trigger.atTick,
      cause: "scenario trigger",
      ...(trigger.announcement ? { publicEvent: { text: trigger.announcement } } : {}),
      ...(trigger.addRules?.length ? { rulesPatch: { json: trigger.addRules.map(resolvePath) } } : {}),
    },
    ...declared,
  ];
}
