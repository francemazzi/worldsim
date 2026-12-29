import type { Locale } from "./LocaleTypes.js";
import type { PromotionLimits } from "./PolicyTypes.js";
import type { ReplayConfig } from "./ReplayTypes.js";
import type { ToolsConfig } from "./ToolTypes.js";
import type { GovernanceConfig } from "./GovernanceTypes.js";
import type { MemoryStore } from "./MemoryTypes.js";
import type { GraphStore } from "./GraphTypes.js";
import type { VectorStore, EmbeddingAdapter } from "./VectorTypes.js";
import type { ProviderQueue } from "../llm/ProviderQueue.js";
import type { PersistenceStore } from "./PersistenceTypes.js";
import type { ConsolidationConfig } from "./ConsolidationTypes.js";
import type { AssetStore } from "./AssetTypes.js";
import type { GroupStore, GatheringStore } from "./SocialTypes.js";
import type { JournalConfig } from "./JournalTypes.js";
import type { WorldPrivacyConfig, ObservabilityConfig } from "./PrivacyTypes.js";
import type { MovementPolicy } from "../plugins/built-in/movement/MovementPolicy.js";
import type { FederationConfig } from "../federation/types.js";
import type { TimelineMetadata } from "./TimelineTypes.js";
import type { SenseConfig } from "./PerceptionTypes.js";
import type { NeedsTemplate } from "./NeedsTypes.js";
import type { LLMAdapterFactory } from "../llm/LLMAdapterPool.js";

export interface WorldContext {
  worldId: string;
  /** Set by the engine. Two runs of the same world have different ones. */
  runId?: string | undefined;
  tickCount: number;
  startedAt: Date;
  metadata: Record<string, unknown>;
}

export type UnroutableMessagePolicy = "broadcast" | "drop" | "error";

export interface MessageRoutingConfig {
  /**
   * Behavior when the legacy cascade cannot find a conversation,
   * neighborhood, or proximity audience. Default: `"broadcast"` for
   * backward compatibility.
   */
  unroutablePolicy?: UnroutableMessagePolicy | undefined;
  /**
   * How many ticks of one minute an SMS, a call line or a direct message waits
   * for its recipient. With longer ticks (`tickMinutes`) it waits at least one. After that it is dropped and logged as `message:expired`.
   * Default: it waits until it is read.
   */
  privateMessageTtlTicks?: number | undefined;
  /**
   * The same for speech and announcements that an agent could not read, for instance because it was
   * paused. Speech that travels through the perception layer lasts as long as its stimulus instead.
   */
  speechTtlTicks?: number | undefined;
  /** How many messages wait for an agent that is not reading. The oldest go first. Default: 100. */
  maxUnread?: number | undefined;
}

export interface WorldConfig {
  worldId?: string | undefined;
  /** Identifies this run of the world, for example in Studio and in the journal. Default: a random one. */
  runId?: string | undefined;
  maxTicks?: number | undefined;
  /** Real time to wait between two ticks. It changes nothing in the world. */
  tickIntervalMs?: number | undefined;
  /**
   * How much time passes in the world during a tick, in minutes. Default: 1.
   * Hourly limits, needs, sleep hours, cooldowns, relationship decay and the wait of
   * private messages follow it, so a longer tick does not need other rates. When it is
   * set, the age of memories follows it too, instead of the clock of the computer.
   */
  tickMinutes?: number | undefined;
  /** Agents that think at the same time: a whole number from 1, or `Infinity`. Default: 100. */
  maxConcurrentAgents?: number | undefined;
  /**
   * Decides who acts first when several agents act at the same time, for example to take the last
   * unit of something. Another seed gives another order, the same seed the same one. An agent with a
   * higher `priority` always comes first.
   */
  seed?: string | undefined;
  /**
   * Default fraction of ticks where agents without a schedule are active (0.0-1.0).
   * Applied as a world-level gate in the TickOrchestrator.
   * Agents with pending messages bypass this gate.
   * Default: 1.0 (all agents active every tick).
   */
  defaultActiveTickRatio?: number | undefined;
  llm: LLMConfig;
  /**
   * Builds the adapter for each distinct LLM configuration, for persons,
   * control agents and world-level calls alike. Use it to plug in another
   * provider, or an instrumented or fake model. Agents that share a
   * configuration share the adapter. Default: `OpenAICompatAdapter`.
   */
  adapterFactory?: LLMAdapterFactory | undefined;
  rulesPath?: {
    json?: string[] | undefined;
    pdf?: string[] | undefined;
  } | undefined;
  memoryStore?: MemoryStore | undefined;
  graphStore?: GraphStore | undefined;
  vectorStore?: VectorStore | undefined;
  embeddingAdapter?: EmbeddingAdapter | undefined;
  persistenceStore?: PersistenceStore | undefined;
  assetStore?: AssetStore | undefined;
  groupStore?: GroupStore | undefined;
  gatheringStore?: GatheringStore | undefined;
  consolidation?: Partial<ConsolidationConfig> | undefined;
  /**
   * LLM config for "light" tier agents (e.g. gpt-4o-mini).
   * Agents with `llmTier: "light"` use this config instead of the main `llm`.
   * If not set, light-tier agents fall back to the main `llm` config.
   */
  lightLlm?: LLMConfig | undefined;
  /**
   * Maximum number of events kept in the in-memory event log.
   * Uses a circular buffer — oldest events are discarded when full.
   * Default: 10,000.
   */
  eventLogMaxSize?: number | undefined;
  /**
   * Default radius (km) for proximity-based messaging when agents lack
   * neighborhood config. Agents without location or with radius 0 fall back
   * to global broadcast. Default: 0 (broadcast, backward-compatible).
   */
  defaultBroadcastRadius?: number | undefined;
  /**
   * Application-neutral message routing behavior. This does not affect
   * perception-mode delivery, whose fallback is configured under
   * `interaction`.
   */
  messageRouting?: MessageRoutingConfig | undefined;
  /**
   * Fraction of non-safe actions evaluated by ControlAgent per tick (0.0-1.0).
   * The others are logged with the verdict `not_evaluated`. Default: 1.0 (evaluate all).
   * A lower rate saves tokens. It saves requests only when a tick has more than 20 actions to
   * evaluate, because each request reads up to 20. Violations among the others are not seen.
   * Ignored in `enforce` mode, where every action needs a verdict.
   */
  controlSamplingRate?: number | undefined;
  /** How many agents may use a stronger model for a while. Needed when an agent has a `promotion`. */
  promotions?: PromotionLimits | undefined;
  /** Writes everything that happens in the run to files. Default: no journal. */
  journal?: JournalConfig | undefined;
  /**
   * Repeats a recorded run, to look at it again, to go on after an interruption or to try another
   * future from the same past. The world must be built in the same way. A difference ends the run
   * with a `ReplayMismatchError`.
   */
  replay?: ReplayConfig | undefined;
  /** How the tools of agents run, above all the ones that reach outside the simulation. */
  tools?: ToolsConfig | undefined;
  /**
   * The language in which the engine and the built-in plugins talk to the models: instructions, tools
   * and their results. It does not translate your own texts. Default "en".
   */
  locale?: Locale | undefined;
  /** Whether verdicts decide what happens (`enforce`, the default with a control agent) or are only recorded (`observe`). */
  governance?: GovernanceConfig | undefined;
  /**
   * Enables LLM response caching for chat calls (not tool calls).
   * Responses are cached by message content hash and expire after `responseCacheTtl` ticks.
   * Default: false (disabled).
   */
  enableResponseCache?: boolean | undefined;
  /** TTL in ticks for cached LLM responses. Default: 5. */
  responseCacheTtl?: number | undefined;
  /**
   * After how many quiet ticks an agent thinks on its own initiative. Until then
   * it acts only on something new: a message, a percept it attends to, its turn in
   * a conversation, an active need, new rules. With 1 it thinks at every tick.
   * Default: {@link DEFAULT_INITIATIVE_INTERVAL} in perception mode, else 1. In legacy
   * mode speech reaches only who acts later in the same tick, so an agent that
   * skips a turn can miss it.
   */
  initiativeInterval?: number | undefined;
  /**
   * How many times to ask the model again when its response is not a valid
   * action. Every attempt is a model call. Default: 0. An invalid response is
   * never shown to other agents: it is logged as `action:invalid`, or as
   * `action:repaired` when a later attempt succeeds.
   */
  responseRepairAttempts?: number | undefined;
  /** Privacy/compliance controls (per-world, integrator-defined profile). */
  privacy?: WorldPrivacyConfig | undefined;
  /** Cost/latency observability configuration (pricing, alert thresholds). */
  observability?: ObservabilityConfig | undefined;
  /**
   * Movement policy used by the built-in MovementPlugin.
   * When omitted, the plugin falls back to `defaultMovementPolicy` — which
   * allows walking within `walkingRadiusMeters` and requires an owned vehicle
   * beyond that radius. Set this to customize for your simulation (public
   * transit, licenses, health/fitness signals, fuel, weather, etc.).
   */
  movementPolicy?: MovementPolicy | undefined;
  /**
   * Walking radius (meters) used by the default movement policy. Ignored
   * when `movementPolicy` is provided. Default: 1500.
   */
  walkingRadiusMeters?: number | undefined;
  /**
   * Multi-world federation. When omitted, the engine behaves exactly as a
   * single isolated world (no transport, no FederationBus, zero overhead).
   * When provided, cross-world routing in MessageBus is enabled and the
   * local world joins the federation through the supplied transport.
   */
  federation?: FederationConfig | undefined;
  /**
   * Realistic-simulation primitives toggle. When omitted (or
   * `mode: "legacy"`), the engine behaves exactly as before: messages flow
   * through the legacy MessageRouter cascade (conversation → neighborhood
   * → proximity → broadcast).
   *
   * When `mode: "perception"`, every `speak` becomes a `Stimulus` going
   * through the PerceptionEngine, agents only see what they actually
   * perceive, and salience drives whether they react. See `Phase 1+` of
   * the Realistic Simulation roadmap for details.
   */
  interaction?: InteractionConfig | undefined;
}

/**
 * Toggle and tuning for the Realistic Simulation primitives layer
 * (Stimulus → Perception → Attention → Causality → Needs → Affordances).
 *
 * All fields are optional. Default behavior is fully backwards compatible
 * (`mode: "legacy"`, no perception layer attached). Phase 1+ of the
 * roadmap progressively wire these knobs to actual engine code.
 */
export interface InteractionConfig {
  /**
   * `"legacy"`     — current behavior, MessageBus cascade routing.
   * `"perception"` — speech and observable events flow through the
   *                  PerceptionEngine; agents only see what their senses
   *                  pick up.
   * Default: `"legacy"`.
   */
  mode?: "legacy" | "perception" | undefined;
  /**
   * In `perception` mode, when an agent emits a stimulus that no perceiver
   * picks up, drop it silently instead of falling back to global broadcast
   * (which is the legacy behavior). Default: `true` in perception mode,
   * `false` in legacy mode (i.e. ignored).
   */
  disableBroadcastFallback?: boolean | undefined;
  /**
   * Hard requirement: every outbound speech must go through perception. If
   * the world has no LocationIndex and no `defaultSenses`, the engine
   * throws on bootstrap instead of silently degrading. Useful for
   * production simulations where silent broadcast would be a bug.
   */
  requirePerception?: boolean | undefined;
  /**
   * Senses applied to agents that don't declare their own. Typical default
   * for a "human-like" simulation:
   *   `[{ channel: "sound", radiusKm: 0.05 },
   *      { channel: "sight", radiusKm: 0.03 },
   *      { channel: "language" }]`.
   */
  defaultSenses?: SenseConfig[] | undefined;
  /**
   * Number of ticks the perception engine keeps stimuli alive after
   * emission, including the current one. Default: `2`. What an agent does
   * can be noticed from the next tick, for one tick at least.
   */
  stimulusRetentionTicks?: number | undefined;
  /**
   * Window (in ticks) the TopicTracker (Phase 3) uses to cluster stimuli
   * into topics. Default `5`.
   */
  topicWindowTicks?: number | undefined;
  /**
   * Default NeedsTemplate applied to agents that do not declare their own
   * `AgentConfig.needs`. Useful to populate hunger/thirst/fatigue/social
   * across an entire scenario without copy-pasting. Default: undefined
   * (agents have no needs unless they declare them).
   */
  defaultNeedsTemplate?: NeedsTemplate | undefined;
  /**
   * When `true` (default in perception mode when agents have needs), the
   * engine auto-registers {@link NeedsSatisfierPlugin} at bootstrap so
   * decaying needs can be satisfied by agent actions. Set `false` to keep
   * needs as narrative pressure only (values drift toward critical).
   */
  autoNeedsSatisfier?: boolean | undefined;
  /**
   * When `true`, bootstrap throws if perception mode is on, agents have
   * needs, and no {@link NeedsSatisfierPlugin} is registered (including
   * via `autoNeedsSatisfier`).
   */
  requireNeedsLoop?: boolean | undefined;
  /**
   * Setting at least one label puts walls between venues: agents with
   * different `location.label`s neither hear nor see each other, however
   * close. The labels listed here are the shared spaces without walls (e.g.
   * corridors, piazza). `officeInteractionPreset` sets it.
   */
  sharedVenueLabels?: string[] | undefined;
}

export interface LLMConfig {
  baseURL: string;
  apiKey: string;
  model: string;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  /** Maximum retry attempts for transient provider errors. Default: 3. */
  maxRetries?: number | undefined;
  /** Initial exponential backoff delay in milliseconds. Default: 500. */
  retryInitialDelayMs?: number | undefined;
  /** Maximum retry delay in milliseconds. Default: 8000. */
  retryMaxDelayMs?: number | undefined;
  /** Exponential backoff multiplier. Default: 2. */
  retryBackoffFactor?: number | undefined;
  /** Optional HTTP headers sent on every LLM request (e.g. OpenRouter HTTP-Referer / X-Title). */
  headers?: Record<string, string> | undefined;
  /**
   * Limits what is sent to the provider at once and in a minute. Persons, control
   * agents and summaries with this configuration share it, and so does everything
   * else that is given the same queue. Default: no limit.
   */
  queue?: ProviderQueue | undefined;
}

export type WorldStatus =
  | "idle"
  | "bootstrapping"
  | "running"
  | "paused"
  | "stopped";

export interface WorldEvent {
  type: string;
  tick: number;
  agentId?: string | undefined;
  payload: unknown;
  timestamp: Date;
  metadata?: TimelineMetadata | undefined;
}
