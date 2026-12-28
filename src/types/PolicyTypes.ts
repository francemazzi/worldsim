import type { Message } from "../messaging/Message.js";
import type { AgentAction, AgentInternalState, AgentProfile } from "./AgentTypes.js";
import type { Relationship } from "./GraphTypes.js";
import type { GeoLocation } from "./LocationTypes.js";
import type { NeedsState } from "./NeedsTypes.js";
import type { Percept } from "./PerceptionTypes.js";
import type { TimelineMetadata } from "./TimelineTypes.js";
import type { LLMConfig } from "./WorldTypes.js";

/**
 * What an agent knows when its turn comes: the same facts a model would find in its prompt, except
 * for the memories. It is a copy, and changing it has no effect.
 */
export interface TurnView {
  agentId: string;
  tick: number;
  profile?: AgentProfile | undefined;
  location?: GeoLocation | undefined;
  state: AgentInternalState;
  /** Messages it has not read yet. In perception mode, speech is in `percepts` instead. */
  messages: Message[];
  /** What it attends to, the most relevant first. Without the words of a language it does not understand. */
  percepts: Percept[];
  relationships: Relationship[];
  needs?: NeedsState | undefined;
  /** What the tools it used in its previous turn returned. */
  toolResults: unknown[];
  /** Its actions that were rejected since its previous turn. */
  rejections: { action: string; reason: string }[];
}

/** What a policy may decide: an action, tools to use before it, or only tools. */
export interface PolicyDecision {
  actionType?: Exclude<AgentAction["actionType"], "tool_call"> | undefined;
  /** What it says or does. Needed to speak and to interact. */
  content?: string | undefined;
  /** Who it speaks to. */
  target?: string | undefined;
  /** Used in this order, before the action. */
  toolCalls?: { name: string; arguments?: Record<string, unknown> | undefined }[] | undefined;
  stateUpdate?: Partial<AgentInternalState> | undefined;
  metadata?: TimelineMetadata | undefined;
}

/**
 * Decides in place of a model. `undefined` means that there is nothing to do. It must depend only on
 * what it is given: for a draw use `worldRandom()`, or the run cannot be repeated.
 */
export type AgentPolicy = (view: TurnView) => PolicyDecision | undefined;

/** When an agent gets a stronger model for some ticks. `WorldConfig.promotions` limits all of them. */
export interface PromotionConfig {
  /** Asked before each decision. The reason to be promoted, or `undefined`. */
  when: (view: TurnView) => string | undefined;
  /** How many ticks it lasts, the one it starts in included. */
  ticks: number;
  /** How many times in a run. Default: 1. */
  maxTimes?: number | undefined;
  /** The model it gets. What is missing comes from `WorldConfig.llm`, which is the default. */
  llm?: Partial<LLMConfig> | undefined;
}

export interface PromotionLimits {
  /** Agents promoted at the same time. */
  maxAtOnce: number;
  /** Promotions in the whole run. Default: no limit. */
  maxTotal?: number | undefined;
}
