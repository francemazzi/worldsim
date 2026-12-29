import type { Locale } from "../../types/LocaleTypes.js";
import type { ToolRunner } from "../../tools/ToolRunner.js";
import type { ActionGate } from "./ActionGate.js";
import type { LLMAdapter } from "../../llm/LLMAdapter.js";
import type { PromotionBudget } from "../../engine/PromotionBudget.js";
import type { MemoryStore } from "../../types/MemoryTypes.js";
import type { GraphStore } from "../../types/GraphTypes.js";
import type { VectorStore, EmbeddingAdapter } from "../../types/VectorTypes.js";
import type { PersistenceStore } from "../../types/PersistenceTypes.js";
import type { AssetStore } from "../../types/AssetTypes.js";
import type { BrainMemory } from "../../memory/BrainMemory.js";
import type { ActivityScheduler } from "../../scheduling/ActivityScheduler.js";
import type { TokenBudgetTracker } from "../../scheduling/TokenBudgetTracker.js";
import type { NeighborhoodManager } from "../../graph/NeighborhoodManager.js";
import type { ConversationManager } from "../../messaging/ConversationManager.js";
import type { LocationIndex } from "../../location/LocationIndex.js";
import type { ControlChannel } from "../../engine/ControlChannel.js";
import type { IntraTickTimeline } from "../../engine/IntraTickTimeline.js";
import type { StimulusBus } from "../../perception/StimulusBus.js";
import type { PerceptionEngine } from "../../perception/PerceptionEngine.js";
import type { TopicTracker } from "../../perception/TopicTracker.js";
import type { NeedsTracker } from "../../needs/NeedsTracker.js";
import type { AffordanceResolver } from "../../entities/AffordanceResolver.js";
import type { PluginRegistry } from "../../plugins/PluginRegistry.js";
import type {
  UnroutableMessagePolicy,
  WorldContext,
} from "../../types/WorldTypes.js";

/**
 * Persistence / recall-related dependencies. Everything an agent may need
 * to read/write its long-term state.
 */
export interface AgentStorageDeps {
  memoryStore?: MemoryStore | undefined;
  graphStore?: GraphStore | undefined;
  vectorStore?: VectorStore | undefined;
  persistenceStore?: PersistenceStore | undefined;
  embeddingAdapter?: EmbeddingAdapter | undefined;
  assetStore?: AssetStore | undefined;
  brainMemory?: BrainMemory | undefined;
}

/**
 * Scheduling and budget-related dependencies that gate per-tick execution.
 */
export interface AgentSchedulingDeps {
  activityScheduler?: ActivityScheduler | undefined;
  tokenBudgetTracker?: TokenBudgetTracker | undefined;
}

/**
 * Social / spatial dependencies that drive message routing between agents.
 */
export interface AgentSocialDeps {
  neighborhoodManager?: NeighborhoodManager | undefined;
  conversationManager?: ConversationManager | undefined;
  locationIndex?: LocationIndex | undefined;
  /** Radius in km for proximity-based messaging. 0 = no proximity fallback. */
  defaultBroadcastRadius?: number | undefined;
  /** Policy applied when no legacy routing audience can be resolved. */
  unroutableMessagePolicy?: UnroutableMessagePolicy | undefined;
}

/**
 * Realistic Simulation deps. When provided, the MessageRouter routes
 * `speak` actions through the perception layer instead of (or alongside)
 * the legacy cascade.
 */
export interface AgentPerceptionDeps {
  stimulusBus?: StimulusBus | undefined;
  perceptionEngine?: PerceptionEngine | undefined;
  pluginRegistry?: Pick<
    PluginRegistry,
    | "hasHook"
    | "runHook"
    | "runStimulusEmitHooks"
    | "runPerceptDeliveredHooks"
    | "runPerceptsGatheredHooks"
    | "runMessageRoutedHooks"
  > | undefined;
  getWorldContext?: (() => WorldContext) | undefined;
  /** When true, fall through to legacy routing if no perceivers found. */
  perceptionFallbackToLegacy?: boolean | undefined;
  /**
   * Topic tracker shared by the world. When provided, the agent can frame
   * its replies as part of an existing thread and the prompt builder
   * surfaces an active "CONVERSATION TOPIC" section.
   */
  topicTracker?: TopicTracker | undefined;
  /**
   * Needs tracker shared by the world. When provided, the agent's prompt
   * surfaces active needs and `isIdle` consults critical needs to decide
   * whether to skip the LLM call.
   */
  needsTracker?: NeedsTracker | undefined;
  /**
   * Resolves actions exposed by entities the agent currently perceives.
   */
  affordanceResolver?: AffordanceResolver | undefined;
}

export interface AgentTimelineDeps {
  timeline?: IntraTickTimeline | undefined;
}

/** Internal line to the engine. Never expose it to tools, plugins or peers. */
export interface AgentControlDeps {
  controlChannel?: ControlChannel | undefined;
}

/** Present in `enforce` mode: the agent does nothing the gate has not allowed. */
export interface AgentGovernanceDeps {
  actionGate?: ActionGate | undefined;
  toolRunner?: ToolRunner | undefined;
}

/** Present when the agent can be promoted. */
export interface AgentPromotionDeps {
  /** The stronger model. */
  promotedLlm?: LLMAdapter | undefined;
  promotionBudget?: PromotionBudget | undefined;
}

/** The language of what the engine writes to the model. */
export interface AgentLanguageDeps {
  locale?: Locale | undefined;
}

/** Diagnostics for the event log. They never reach other agents or plugins' action hooks. */
export interface AgentDiagnosticsDeps {
  /** Runs what changes the world for others when no other agent is acting. Default: at once. */
  exclusive?: (<T>(agentId: string, work: () => Promise<T>) => Promise<T>) | undefined;
  logDiagnostic?: (<T extends AgentDiagnosticType>(type: T, payload: AgentDiagnostics[T]) => void) | undefined;
  /** For the journal of the run: what the agent is about to read. */
  recordTurn?: ((turn: TurnRecord) => void) | undefined;
  /** Quiet ticks before the agent thinks on its own initiative. */
  initiativeInterval?: number | undefined;
  /** How many times to ask the model again after an invalid response. Default 0. */
  responseRepairAttempts?: number | undefined;
}

export interface TurnRecord {
  round: number;
  /** The number of the first action that can come out of it. */
  firstAction: number;
  /** IDs, without the speech that `percepts` already contains. */
  messages: string[];
  /** IDs of stimuli, the ones with most weight first. */
  percepts: string[];
  /** Stimuli that reached its senses and not its prompt. */
  ignored: { attention: string[]; plugin: string[] };
}

export interface AgentDiagnostics {
  /** The token budget has no room for a request, so the turn ended without it. */
  "budget:exhausted": { reason: string };
  "action:invalid": AgentDiagnostic;
  "action:repaired": AgentDiagnostic;
  /** It has a stronger model from this tick, and is back in `untilTick`. */
  "agent:promoted": { reason: string; untilTick: number };
  /** It asked for a stronger model and there is no room. Logged once until it stops asking. */
  "agent:promotion-refused": { reason: string; refusedBecause: string };
  "agent:promotion-ended": { reason: "time" | "budget" };
  /** Actions that were not saved in the memory or persistence store. */
  "memory:write-failed": MemoryWriteDiagnostic;
  /** Actions that are saved but cannot be found by semantic search. */
  "memory:projection-failed": MemoryWriteDiagnostic;
}

export type AgentDiagnosticType = keyof AgentDiagnostics;

export interface MemoryWriteDiagnostic {
  entryIds: string[];
  errors: string[];
}

export interface AgentDiagnostic {
  reason: string;
  /** Start of the model's response, for debugging. */
  response: string;
  repairAttempts: number;
}
