import { z } from "zod";
import type {
  AgentAction,
  AgentInternalState,
} from "../../types/AgentTypes.js";
import type { TimelineMetadata } from "../../types/TimelineTypes.js";

const actionTypeSchema = z.enum([
  "speak",
  "observe",
  "interact",
  "tool_call",
  "finish",
  "perceive",
]) satisfies z.ZodType<AgentAction["actionType"]>;

/** A field with the wrong type is left out, so it does not change the state. */
const stateUpdateSchema = z.object({
  mood: z.string().optional().catch(undefined),
  energy: z.number().optional().catch(undefined),
  goals: z.array(z.string()).optional().catch(undefined),
  beliefs: z.record(z.string(), z.unknown()).optional().catch(undefined),
  knowledge: z.record(z.string(), z.unknown()).optional().catch(undefined),
  custom: z.record(z.string(), z.unknown()).optional().catch(undefined),
});

/** The JSON envelope the model is instructed to return. */
const agentActionSchema = z
  .object({
    actionType: actionTypeSchema,
    content: z.unknown().optional(),
    target: z.unknown().optional(),
    language: z.unknown().optional(),
    topicId: z.unknown().optional(),
    inResponseTo: z.unknown().optional(),
    intensity: z.unknown().optional(),
    metadata: z.record(z.string(), z.unknown()).optional().catch(undefined),
    stateUpdate: stateUpdateSchema.optional().catch(undefined),
  })
  .superRefine((value, ctx) => {
    const { actionType, content } = value;
    const missing = content == null || (typeof content === "string" && content.trim() === "");
    if (actionType === "speak" && (missing || typeof content !== "string")) {
      ctx.addIssue({ code: "custom", path: ["content"], message: '"speak" needs a non-empty text' });
    } else if (actionType === "interact" && missing) {
      ctx.addIssue({ code: "custom", path: ["content"], message: '"interact" needs a description' });
    }
  });

type RawAgentAction = z.infer<typeof agentActionSchema>;

export interface ParsedAction {
  valid: true;
  actionType: AgentAction["actionType"];
  payload: unknown;
  metadata?: TimelineMetadata | undefined;
  stateUpdate?: Partial<AgentInternalState>;
}

/** A response that is not an action. It must never reach other agents. */
export interface InvalidAction {
  valid: false;
  reason: string;
}

/**
 * Parses the raw LLM content into a structured {@link ParsedAction}.
 *
 * The contract is: the LLM returns text that contains a JSON object describing
 * the action. Anything else is an {@link InvalidAction} with the reason.
 */
export function parseAgentAction(rawContent: string | undefined): ParsedAction | InvalidAction {
  const content = (rawContent ?? "").trim();
  if (content === "") return { valid: false, reason: "empty response" };

  const json = findJsonObject(content);
  if (typeof json === "string") return { valid: false, reason: json };

  const result = agentActionSchema.safeParse(json.value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue?.path.join(".");
    return { valid: false, reason: [path, issue?.message].filter(Boolean).join(": ") };
  }

  const { actionType, content: payload, stateUpdate } = result.data;
  const metadata = extractMetadata(result.data);
  return {
    valid: true,
    actionType,
    payload: payload ?? "",
    ...(metadata ? { metadata } : {}),
    ...(stateUpdate ? { stateUpdate: definedOnly(stateUpdate) } : {}),
  };
}

/** Returns the first JSON object in the text, or the reason why there is none. */
function findJsonObject(content: string): { value: unknown } | string {
  let start = content.indexOf("{");
  if (start === -1) return "no JSON object in the response";
  while (start !== -1) {
    const end = findObjectEnd(content, start);
    if (end === -1) return "truncated JSON object";
    try {
      return { value: JSON.parse(stripJsonComments(content.slice(start, end + 1))) };
    } catch {
      start = content.indexOf("{", end + 1);
    }
  }
  return "malformed JSON object";
}

/** Index of the brace that closes the one at `start`, or -1. */
function findObjectEnd(content: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let i = start; i < content.length; i++) {
    const ch = content[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === "\"") inString = false;
    } else if (ch === "\"") {
      inString = true;
    } else if (ch === "/" && content[i + 1] === "/") {
      while (i < content.length && content[i] !== "\n") i++;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}" && --depth === 0) {
      return i;
    }
  }
  return -1;
}

function definedOnly(
  update: z.infer<typeof stateUpdateSchema>,
): Partial<AgentInternalState> {
  return Object.fromEntries(
    Object.entries(update).filter(([, value]) => value !== undefined),
  ) as Partial<AgentInternalState>;
}

function extractMetadata(parsed: RawAgentAction): TimelineMetadata | undefined {
  const out: TimelineMetadata = {};
  if (parsed.metadata) {
    assignString(out, "topicId", parsed.metadata["topicId"]);
    assignString(out, "inResponseTo", parsed.metadata["inResponseTo"]);
    assignIntensity(out, parsed.metadata["intensity"]);
    assignLanguage(out, parsed.metadata["language"]);
  }
  assignString(out, "topicId", parsed.topicId);
  assignString(out, "inResponseTo", parsed.inResponseTo);
  assignString(out, "target", parsed.target);
  assignIntensity(out, parsed.intensity);
  assignLanguage(out, parsed.language);
  return Object.keys(out).length > 0 ? out : undefined;
}

function assignString(
  out: TimelineMetadata,
  key: "topicId" | "inResponseTo" | "target",
  value: unknown,
): void {
  if (isUsefulId(value)) {
    out[key] = value.trim();
  }
}

function assignIntensity(out: TimelineMetadata, value: unknown): void {
  if (typeof value === "number" && Number.isFinite(value)) {
    out.intensity = Math.max(0, Math.min(1, value));
  }
}

/** Only BCP-47 codes: any other value would make the speech unintelligible to every listener. */
function assignLanguage(out: TimelineMetadata, value: unknown): void {
  if (typeof value === "string" && /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(value.trim())) {
    out.language = value.trim();
  }
}

function isUsefulId(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  return trimmed !== "0"
    && trimmed.toLowerCase() !== "null"
    && trimmed.toLowerCase() !== "undefined"
    && trimmed !== "-";
}

function stripJsonComments(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    const next = input[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === "\"") {
        inString = false;
      }
      continue;
    }
    if (ch === "\"") {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < input.length && input[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    out += ch;
  }
  return out;
}

/**
 * Returns the energy cost (points to subtract from the agent's energy)
 * associated with a given action type. Used as a fallback when the LLM
 * does not include an explicit `stateUpdate.energy`.
 */
export function defaultEnergyCost(
  actionType: AgentAction["actionType"],
): number {
  switch (actionType) {
    case "observe":
      return 2;
    case "perceive":
      // Passive acknowledgement: the agent noticed something but did not
      // act on it. Should not deplete energy.
      return 0;
    case "finish":
      return 0;
    default:
      return 5;
  }
}

/**
 * Computes a new energy value after applying the default decay for the
 * given action type. Clamps at 0.
 */
export function applyEnergyDecay(
  currentEnergy: number,
  actionType: AgentAction["actionType"],
): number {
  const cost = defaultEnergyCost(actionType);
  return Math.max(0, currentEnergy - cost);
}
