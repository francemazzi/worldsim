import type { WorldSimPlugin } from "../../types/PluginTypes.js";
import type { AgentAction } from "../../types/AgentTypes.js";
import type { NeedsTracker } from "../../needs/NeedsTracker.js";
import type { TopicTracker } from "../../perception/TopicTracker.js";
import type { AgentRegistry } from "../../agents/AgentRegistry.js";
import type { Entity, EntityRegistry } from "../../types/EntityTypes.js";
import type { NeedsState } from "../../types/NeedsTypes.js";
import type { WorldContext } from "../../types/WorldTypes.js";
import type { ActivityScheduler } from "../../scheduling/ActivityScheduler.js";
import {
  type ConfigurablePlugin,
  type PluginRuntimeContext,
} from "../capabilities/ConfigurablePlugin.js";

/**
 * A `satisfy` callback handed to {@link NeedsSatisfyRule.apply}. The plugin
 * routes it through {@link NeedsTracker.satisfy} so rules don't depend on
 * the engine's internals.
 */
export type SatisfyFn = (needId: string, amount: number) => void;

/**
 * Helpers exposed to a rule when it fires. They let advanced rules look
 * beyond the action itself (current topic participants, agent energy).
 */
export interface NeedsSatisfyRuleContext {
  /** Topic id the action was attached to, when known. */
  topicId?: string | undefined;
  /** Number of distinct participants in that topic, including the actor. */
  topicParticipants?: number | undefined;
  /** Energy level of the actor (0-100), when available. */
  energy?: number | undefined;
}

export interface NeedsSatisfyRule {
  /** Optional human-readable id, useful for logging/debug. */
  id?: string | undefined;
  /**
   * Pure predicate. Should be cheap: it runs for every action, every tick.
   */
  match: (action: AgentAction, ctx: NeedsSatisfyRuleContext) => boolean;
  /**
   * Apply the satisfaction. Use the `satisfy` callback as many times as
   * needed (typically once).
   */
  apply: (
    action: AgentAction,
    satisfy: SatisfyFn,
    ctx: NeedsSatisfyRuleContext,
  ) => void;
}

export interface NeedsSatisfierPluginOptions {
  /**
   * Custom rules. They come first: a need that a custom rule satisfies is not
   * satisfied again by a built-in one. Use `satisfy(needId, 0)` to switch the
   * built-in effect off for the actions the rule matches.
   */
  rules?: NeedsSatisfyRule[] | undefined;
  /** Include the built-in default rules (eat/drink/rest/talk). Default: `true`. */
  defaultRules?: boolean | undefined;
  /** Include affordance-verb and tool-result rules. Default: `true`. */
  structuredRules?: boolean | undefined;
}

/**
 * Patterns the default rules use to detect intent in free-form payloads.
 * Italian + English; case-insensitive.
 */
const EAT_PATTERN = /(\beat\b|\beating\b|\bate\b|\bfood\b|\bmangi\w*\b|\bmangia\w*\b|\bcibo\b|\bpranzo\b|\bcena\b|\bcolazion[ae]\b|\bspuntino\b)/i;
const DRINK_PATTERN = /(\bdrink\b|\bdrinking\b|\bdrank\b|\bwater\b|\bbere\b|\bbev\w*\b|\bcaff[eè]\b|\bacqua\b|\bt[eè]\b|\bbirra\b|\bvino\b)/i;
const REST_PATTERN = /(\brest(ing)?\b|\bsleep(ing)?\b|\bnap\b|\brelax\b|\bripos\w*\b|\bdorm\w*\b|\bpisolino\b)/i;

const AFFORDANCE_SATISFY: Record<string, { needId: string; amount: number }> = {
  eat: { needId: "hunger", amount: 0.35 },
  drink: { needId: "thirst", amount: 0.35 },
  sit: { needId: "fatigue", amount: 0.25 },
  rest: { needId: "fatigue", amount: 0.3 },
  sleep: { needId: "fatigue", amount: 0.4 },
  pet: { needId: "social", amount: 0.2 },
  talk: { needId: "social", amount: 0.15 },
};

/**
 * Default rule set. Each rule fires only when the corresponding need is
 * known to the {@link NeedsTracker}; the tracker silently drops calls for
 * unknown agents/needs, so the rules are safe to apply unconditionally.
 */
export function defaultNeedsSatisfyRules(): NeedsSatisfyRule[] {
  return [
    {
      id: "eat",
      match: (action) => action.actionType === "interact" && payloadMatches(action.payload, EAT_PATTERN),
      apply: (_action, satisfy) => satisfy("hunger", 0.3),
    },
    {
      id: "drink",
      match: (action) => action.actionType === "interact" && payloadMatches(action.payload, DRINK_PATTERN),
      apply: (_action, satisfy) => satisfy("thirst", 0.3),
    },
    {
      id: "rest-explicit",
      match: (action) => action.actionType === "interact" && payloadMatches(action.payload, REST_PATTERN),
      apply: (_action, satisfy) => satisfy("fatigue", 0.3),
    },
    {
      id: "rest-low-energy",
      match: (action, ctx) => {
        if (action.actionType !== "finish" && action.actionType !== "observe") return false;
        return typeof ctx.energy === "number" && ctx.energy < 30;
      },
      apply: (_action, satisfy) => satisfy("fatigue", 0.2),
    },
    {
      id: "social-talk",
      match: (action, ctx) => {
        if (action.actionType !== "speak") return false;
        return (ctx.topicParticipants ?? 0) >= 2;
      },
      apply: (_action, satisfy) => satisfy("social", 0.1),
    },
  ];
}

/** The needs that the uses of limited entities satisfy, such as thirst for a well. */
function limitedNeeds(entities: Iterable<Entity>): string[] {
  return [...entities].flatMap(({ affordances = [] }) => affordances.flatMap(({ verb, consumes }) => {
    const effect = consumes === undefined ? undefined : effectOfVerb(verb);
    return effect ? [effect.needId] : [];
  }));
}

function effectOfVerb(verb: string): { needId: string; amount: number } | undefined {
  const known = verb.toLowerCase();
  return Object.hasOwn(AFFORDANCE_SATISFY, known) ? AFFORDANCE_SATISFY[known] : undefined;
}

/** Fatigue recovered per tick while asleep, on top of the need's own rates. */
const SLEEP_RECOVERY_PER_TICK = 0.02;

/** Rules that match structured affordance verbs and tool side-effects. */
export function structuredNeedsSatisfyRules(): NeedsSatisfyRule[] {
  return [
    {
      id: "affordance-verb",
      match: (action) => affordanceEffects(action).size > 0,
      apply: (action, satisfy) => {
        for (const [needId, amount] of affordanceEffects(action)) satisfy(needId, amount);
      },
    },
    {
      id: "tool-energy-restored",
      match: (action) => {
        const restored = extractNumericField(action.payload, "energyRestored");
        return restored != null && restored > 0;
      },
      apply: (action, satisfy) => {
        const restored = extractNumericField(action.payload, "energyRestored") ?? 0;
        satisfy("fatigue", Math.min(0.4, restored / 100));
      },
    },
    {
      id: "tool-harvest-food",
      match: (action) => {
        return structuredRecords(action.payload).some(
          (rec) => rec["harvested"] != null || rec["cropYield"] != null,
        );
      },
      apply: (_action, satisfy) => satisfy("hunger", 0.25),
    },
    {
      id: "tool-social-effect",
      match: (action) => {
        const effect = extractStringField(action.payload, "socialEffect");
        return effect != null && /social|standing|friend/i.test(effect);
      },
      apply: (_action, satisfy) => satisfy("social", 0.15),
    },
  ];
}

/**
 * Built-in plugin that closes the needs feedback loop: it inspects every
 * agent action and applies "satisfy" deltas to the matching needs (eating
 * lowers hunger, drinking lowers thirst, resting lowers fatigue, talking
 * lowers social).
 *
 * An action satisfies each need at most once. Rules are tried in order, custom,
 * then structured, then keywords, and the first one that satisfies a need wins.
 *
 * A need that a limited resource covers is not satisfied by describing the act, but only by a tool
 * that did it, or by a custom rule.
 *
 * The engine auto-registers this plugin in perception mode when agents have
 * needs, unless `interaction.autoNeedsSatisfier` is `false`.
 */
export class NeedsSatisfierPlugin implements WorldSimPlugin, ConfigurablePlugin {
  readonly name = "needs-satisfier";
  readonly version = "1.2.0";
  readonly parallel = true;

  private readonly rules: NeedsSatisfyRule[];
  private readonly customRules: ReadonlySet<NeedsSatisfyRule>;
  /** They stay limited when the resource is removed. */
  private readonly limited = new Set<string>();
  private entityRegistry?: EntityRegistry | undefined;
  private needsTracker?: NeedsTracker | undefined;
  private topicTracker?: TopicTracker | undefined;
  private agentRegistry?: AgentRegistry | undefined;
  private activityScheduler?: ActivityScheduler | undefined;

  constructor(options: NeedsSatisfierPluginOptions = {}) {
    const useDefaults = options.defaultRules ?? true;
    const useStructured = options.structuredRules ?? true;
    const base = useDefaults ? defaultNeedsSatisfyRules() : [];
    const structured = useStructured ? structuredNeedsSatisfyRules() : [];
    this.customRules = new Set(options.rules);
    this.rules = [...this.customRules, ...structured, ...base];
  }

  /** Returns every rule in the order it is tried. Mostly useful for tests. */
  getRules(): readonly NeedsSatisfyRule[] {
    return this.rules;
  }

  onRuntimeReady(ctx: PluginRuntimeContext): void {
    this.needsTracker = ctx.needsTracker;
    this.topicTracker = ctx.topicTracker;
    this.agentRegistry = ctx.agentRegistry;
    this.activityScheduler = ctx.activityScheduler;
    this.entityRegistry = ctx.entityRegistry;
    this.updateLimitedNeeds();
  }

  async afterCommit(action: AgentAction): Promise<void> {
    const tracker = this.needsTracker;
    if (!tracker?.get(action.agentId)) return;

    const ruleCtx = this.buildContext(action);
    const satisfied = new Set<string>();
    const isDescription = action.actionType === "interact";
    if (isDescription) this.updateLimitedNeeds();

    for (const rule of this.rules) {
      if (!rule.match(action, ruleCtx)) continue;
      const effects = new Map<string, number>();
      rule.apply(
        action,
        (needId, amount) => effects.set(needId, (effects.get(needId) ?? 0) + amount),
        ruleCtx,
      );
      for (const [needId, amount] of effects) {
        if (satisfied.has(needId)) continue;
        if (isDescription && this.limited.has(needId) && !this.customRules.has(rule)) continue;
        satisfied.add(needId);
        tracker.satisfy(action.agentId, needId, amount);
      }
    }
  }

  async onNeedsTick(
    agentId: string,
    needs: NeedsState,
    ctx: WorldContext,
  ): Promise<NeedsState> {
    const agent = this.agentRegistry?.get(agentId);
    const schedule = agent?.getConfig().schedule;
    if (!schedule?.sleepCycle || !this.activityScheduler) return needs;

    const tick = ctx.tickCount;
    const inSleepWindow = !this.activityScheduler.shouldActivate(agentId, tick, schedule);
    if (!inSleepWindow) return needs;

    // The tracker has already applied this tick's decay and regeneration.
    return {
      needs: needs.needs.map((n) => (
        n.id === "fatigue"
          ? { ...n, value: Math.max(0, n.value - SLEEP_RECOVERY_PER_TICK) }
          : { ...n }
      )),
    };
  }

  private updateLimitedNeeds(): void {
    for (const need of limitedNeeds(this.entityRegistry?.values() ?? [])) this.limited.add(need);
  }

  private buildContext(action: AgentAction): NeedsSatisfyRuleContext {
    const ctx: NeedsSatisfyRuleContext = {};
    const meta = action.metadata as Record<string, unknown> | undefined;
    const topicId = typeof meta?.["topicId"] === "string" ? (meta["topicId"] as string) : undefined;
    if (topicId) {
      ctx.topicId = topicId;
      const topic = this.topicTracker?.getTopic(topicId);
      if (topic) ctx.topicParticipants = topic.participants.size;
    }
    const agent = this.agentRegistry?.get(action.agentId);
    if (agent) ctx.energy = agent.getInternalState().energy;
    return ctx;
  }
}

/** The objects a payload describes: itself, then the results of the tools it reports. */
function structuredRecords(payload: unknown): Record<string, unknown>[] {
  if (!isRecord(payload)) return [];
  const toolResults = payload["toolResults"];
  return [
    payload,
    payload["result"],
    payload["toolResult"],
    ...(Array.isArray(toolResults) ? toolResults : []),
  ].filter(isRecord);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** What the affordance verbs of an action satisfy: one amount per need. */
function affordanceEffects(action: AgentAction): Map<string, number> {
  const effects = new Map<string, number>();
  if (action.actionType !== "interact" && action.actionType !== "tool_call") return effects;
  for (const record of structuredRecords(action.payload)) {
    const verb = extractAffordanceVerb(record);
    const effect = verb == null ? undefined : effectOfVerb(verb);
    if (effect && !effects.has(effect.needId)) effects.set(effect.needId, effect.amount);
  }
  return effects;
}

function extractAffordanceVerb(record: Record<string, unknown>): string | undefined {
  for (const key of ["affordanceVerb", "verb", "action"]) {
    const v = record[key];
    if (typeof v === "string" && v.length > 0) return v.toLowerCase();
  }
  return undefined;
}

function extractNumericField(payload: unknown, field: string): number | undefined {
  return structuredRecords(payload)
    .map((record) => record[field])
    .find((v): v is number => typeof v === "number" && Number.isFinite(v));
}

function extractStringField(payload: unknown, field: string): string | undefined {
  return structuredRecords(payload)
    .map((record) => record[field])
    .find((v): v is string => typeof v === "string");
}

function payloadMatches(payload: unknown, pattern: RegExp): boolean {
  const text = stringifyPayload(payload);
  return text ? pattern.test(text) : false;
}

function stringifyPayload(payload: unknown): string {
  if (payload == null) return "";
  if (typeof payload === "string") return payload;
  if (typeof payload === "number" || typeof payload === "boolean") return String(payload);
  if (typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    const candidates = [
      obj["content"],
      obj["text"],
      obj["message"],
      obj["target"],
      obj["action"],
      obj["description"],
      obj["affordanceVerb"],
      obj["verb"],
    ].filter((v): v is string => typeof v === "string");
    if (candidates.length > 0) return candidates.join(" ");
    try {
      return JSON.stringify(payload);
    } catch {
      return "";
    }
  }
  return "";
}
