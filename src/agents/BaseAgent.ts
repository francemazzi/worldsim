import { cloneValue, createInitialState } from "./internal/cloneState.js";
import { AgentLifecycle } from "./AgentLifecycle.js";
import {
  buildProfilePrompt,
  buildStatePrompt,
  buildMemoryPrompt,
  buildRelationshipPrompt,
  buildKnowledgePrompt,
  buildSemanticMemoryPrompt,
  buildPersonalityEnforcement,
  buildSocialDynamics,
  buildConflictInstructions,
  buildAssetPrompt,
} from "./ProfilePromptBuilder.js";
import { promptsFor, type Prompts } from "../prompts/index.js";
import { DEFAULT_LOCALE } from "../prompts/locale.js";
import type { MessageBus } from "../messaging/MessageBus.js";
import { createMessageId } from "../messaging/MessageBus.js";
import type { LLMAdapter } from "../llm/LLMAdapter.js";
import type {
  AgentConfig,
  AgentAction,
  AgentStatus,
  AgentControlEvent,
  AgentProfile,
  AgentInternalState,
} from "../types/AgentTypes.js";
import type { WorldContext, WorldEvent } from "../types/WorldTypes.js";
import type { RulesContext, Rule } from "../types/RulesTypes.js";
import type { MemoryStore, MemoryEntry } from "../types/MemoryTypes.js";
import type { GraphStore, Relationship } from "../types/GraphTypes.js";
import type { ConsolidatedKnowledge } from "../types/PersistenceTypes.js";
import type { Message } from "../messaging/Message.js";
import type { BrainMemory } from "../memory/BrainMemory.js";
import { ActivityScheduler } from "../scheduling/ActivityScheduler.js";
import { TokenBudgetTracker } from "../scheduling/TokenBudgetTracker.js";
import type { TokenBudgetResult } from "../scheduling/TokenBudgetTracker.js";
import type { NeighborhoodManager } from "../graph/NeighborhoodManager.js";
import type { ConversationManager } from "../messaging/ConversationManager.js";
import type { LocationIndex } from "../location/LocationIndex.js";
import type { GeoLocation } from "../types/LocationTypes.js";
import type {
  AgentStorageDeps,
  AgentSchedulingDeps,
  AgentSocialDeps,
  AgentPerceptionDeps,
  AgentTimelineDeps,
  AgentControlDeps,
  AgentDiagnosticsDeps,
  AgentGovernanceDeps,
  AgentPromotionDeps,
  AgentLanguageDeps,
} from "./internal/AgentDeps.js";

export type {
  AgentStorageDeps,
  AgentSchedulingDeps,
  AgentSocialDeps,
  AgentPerceptionDeps,
  AgentTimelineDeps,
} from "./internal/AgentDeps.js";

/**
 * Aggregate of every dependency an agent may need. Preserved as a single
 * type alias for backward compatibility; internally callers are encouraged
 * to accept only the slice of dependencies they actually use
 * ({@link AgentStorageDeps}, {@link AgentSchedulingDeps},
 * {@link AgentSocialDeps}, {@link AgentPerceptionDeps}).
 */
export type AgentStoreOptions = AgentStorageDeps &
  AgentSchedulingDeps &
  AgentSocialDeps &
  AgentPerceptionDeps &
  AgentTimelineDeps &
  AgentControlDeps &
  AgentGovernanceDeps &
  AgentPromotionDeps &
  AgentLanguageDeps &
  AgentDiagnosticsDeps;

export interface TickContext {
  memories: MemoryEntry[];
  relationships: Relationship[];
  relevantMemories?: MemoryEntry[] | undefined;
  knowledge?: ConsolidatedKnowledge[] | undefined;
  assets?: import("../types/AssetTypes.js").Asset[] | undefined;
  household?: import("../types/AssetTypes.js").Household | undefined;
  currentVenue?: import("../types/AssetTypes.js").Venue | undefined;
}

const TOKEN_BUDGET = "token-budget";

export abstract class BaseAgent {
  protected config: AgentConfig;
  protected llm: LLMAdapter;
  protected bus: MessageBus;
  protected memoryStore?: MemoryStore | undefined;
  protected graphStore?: GraphStore | undefined;
  protected brainMemory?: BrainMemory | undefined;
  protected assetStore?: import("../types/AssetTypes.js").AssetStore | undefined;
  protected activityScheduler?: ActivityScheduler | undefined;
  protected tokenBudgetTracker?: TokenBudgetTracker | undefined;
  protected neighborhoodManager?: NeighborhoodManager | undefined;
  protected conversationManager?: ConversationManager | undefined;
  protected locationIndex?: LocationIndex | undefined;
  protected defaultBroadcastRadius?: number | undefined;
  protected timeline?: import("../engine/IntraTickTimeline.js").IntraTickTimeline | undefined;
  protected controlChannel?: import("../engine/ControlChannel.js").ControlChannel | undefined;
  protected internalState: AgentInternalState;
  protected readonly prompts: Prompts;
  private lifecycle: AgentLifecycle = new AgentLifecycle();
  private pausedBy: string | undefined;

  constructor(
    config: AgentConfig,
    llm: LLMAdapter,
    bus: MessageBus,
    options?: AgentStoreOptions,
  ) {
    this.config = config;
    this.llm = llm;
    this.bus = bus;
    this.prompts = promptsFor(options?.locale ?? DEFAULT_LOCALE);
    this.memoryStore = options?.memoryStore;
    this.graphStore = options?.graphStore;
    this.brainMemory = options?.brainMemory;
    this.activityScheduler = options?.activityScheduler;
    this.tokenBudgetTracker = options?.tokenBudgetTracker;
    this.neighborhoodManager = options?.neighborhoodManager;
    this.conversationManager = options?.conversationManager;
    this.locationIndex = options?.locationIndex;
    this.defaultBroadcastRadius = options?.defaultBroadcastRadius;
    this.timeline = options?.timeline;
    this.controlChannel = options?.controlChannel;
    this.assetStore = options?.assetStore;
    this.internalState = createInitialState(config.initialState);
  }

  get id(): string {
    return this.config.id;
  }

  /** Who acts first, when several act at the same time. */
  get priority(): number {
    return this.config.priority ?? 0;
  }

  get role(): AgentConfig["role"] {
    return this.config.role;
  }

  get status(): AgentStatus {
    return this.lifecycle.current;
  }

  get isActive(): boolean {
    return this.lifecycle.isActive;
  }

  getProfile(): AgentProfile | undefined {
    return this.config.profile;
  }

  /** Returns a snapshot. Use {@link updateInternalState} to change the state. */
  getInternalState(): Readonly<AgentInternalState> {
    return cloneValue(this.internalState);
  }

  getLLM(): LLMAdapter {
    return this.llm;
  }

  getConfig(): Readonly<AgentConfig> {
    return this.config;
  }

  /**
   * Builds the full agent context for chat mode.
   * Override in subclasses to include memories, relationships, etc.
   */
  async buildChatContext(
    rules: RulesContext,
  ): Promise<{ systemPrompt: string; state: AgentInternalState }> {
    const systemPrompt = this.buildSystemPrompt(rules);
    return { systemPrompt, state: cloneValue(this.internalState) };
  }

  /** Applies a copy of the updates. Records are merged by key, goals are replaced. */
  updateInternalState(updates: Partial<AgentInternalState>): void {
    updates = cloneValue(updates);
    if (updates.mood != null) this.internalState.mood = updates.mood;
    if (updates.energy != null) this.internalState.energy = updates.energy;
    if (updates.goals) this.internalState.goals = updates.goals;
    if (updates.beliefs) {
      Object.assign(this.internalState.beliefs, updates.beliefs);
    }
    if (updates.knowledge) {
      Object.assign(this.internalState.knowledge, updates.knowledge);
    }
    if (updates.custom) {
      Object.assign(this.internalState.custom, updates.custom);
    }
  }

  start(tick = 0): void {
    if (this.lifecycle.transition("start")) {
      this.emitLifecycleEvent("agent:start", "world-engine", tick);
    }
  }

  pause(tick = 0, requestedBy = "host"): void {
    const alreadyPaused = this.status === "paused";
    // Who pauses an agent that its budget has suspended wants it to stay so.
    if (!alreadyPaused || requestedBy !== TOKEN_BUDGET) this.pausedBy = requestedBy;
    if (this.lifecycle.transition("pause")) {
      this.emitLifecycleEvent("agent:pause", requestedBy, tick);
    }
  }

  resume(tick = 0, requestedBy = "host"): void {
    if (this.lifecycle.transition("resume")) {
      this.emitLifecycleEvent("agent:resume", requestedBy, tick);
    }
  }

  stop(tick = 0, requestedBy = "host"): void {
    if (this.lifecycle.transition("stop")) {
      this.emitLifecycleEvent("agent:stop", requestedBy, tick);
    }
  }

  /** Ends a suspension of the token budget once it has renewed. A pause that someone asked for stays. */
  resumeAfterRenewal(tick: number): void {
    if (this.status !== "paused" || this.pausedBy !== TOKEN_BUDGET) return;
    if (this.tokenBudgetTracker?.canProceed(this.id, this.config.tokenBudget).allowed) {
      this.resume(tick, TOKEN_BUDGET);
    }
  }

  protected shouldSkipTick(currentTick: number, followSchedule = true): boolean {
    if (!this.lifecycle.isActive) return true;

    // Check activity schedule
    if (followSchedule && this.activityScheduler) {
      if (!this.activityScheduler.shouldActivate(this.id, currentTick, this.config.schedule)) {
        return true;
      }
    }

    // Check token budget
    if (this.tokenBudgetTracker) {
      const result = this.tokenBudgetTracker.canProceed(this.id, this.tokenBudget());
      if (!result.allowed) {
        this.applyBudgetPolicy(result, currentTick);
        return true;
      }
    }

    return false;
  }

  /** The budget its next decision must respect. */
  protected tokenBudget(): AgentConfig["tokenBudget"] {
    return this.config.tokenBudget;
  }

  private applyBudgetPolicy(result: TokenBudgetResult, tick: number): void {
    if (result.limit === "tick") return;
    switch (result.policy) {
      case "pause":
        this.pause(tick, TOKEN_BUDGET);
        break;
      case "stop":
        this.stop(tick, TOKEN_BUDGET);
        break;
      case "degrade":
        // Up to the limit it thinks with less context. At the limit there is nothing left to reduce.
        break;
    }
  }

  /**
   * Checks if the agent is in degraded mode due to token budget.
   */
  protected isDegraded(): boolean {
    return this.tokenBudgetTracker?.isDegraded(this.id, this.config.tokenBudget) ?? false;
  }

  abstract tick(ctx: WorldContext, rules: RulesContext): Promise<AgentAction[]>;

  protected buildSystemPrompt(
    rules: RulesContext,
    tickContext?: TickContext,
  ): string {
    const sections: string[] = [];

    if (this.config.profile) {
      sections.push(buildProfilePrompt(this.profileAtCurrentPosition(this.config.profile), this.prompts));
    }

    if (this.config.systemPrompt) {
      sections.push(this.config.systemPrompt);
    }

    if (this.config.profile || this.config.initialState) {
      sections.push(buildStatePrompt(this.internalState, this.prompts));
    }

    if (tickContext) {
      const memorySection = buildMemoryPrompt(tickContext.memories, this.prompts);
      if (memorySection) sections.push(memorySection);

      if (tickContext.relevantMemories && tickContext.relevantMemories.length > 0) {
        const semanticSection = buildSemanticMemoryPrompt(tickContext.relevantMemories, this.prompts);
        if (semanticSection) sections.push(semanticSection);
      }

      if (tickContext.knowledge && tickContext.knowledge.length > 0) {
        const knowledgeSection = buildKnowledgePrompt(tickContext.knowledge, this.prompts);
        if (knowledgeSection) sections.push(knowledgeSection);
      }

      const relSection = buildRelationshipPrompt(tickContext.relationships, this.prompts);
      if (relSection) sections.push(relSection);

      // Assets & venue context
      if (tickContext.assets && tickContext.assets.length > 0) {
        const assetSection = buildAssetPrompt(
          tickContext.assets,
          this.prompts,
          tickContext.household,
          tickContext.currentVenue,
        );
        if (assetSection) sections.push(assetSection);
      }

      // Personality enforcement + social dynamics (only for person agents with profiles)
      if (this.config.role === "person" && this.config.profile) {
        sections.push(buildPersonalityEnforcement(this.config.profile, this.prompts));
        sections.push(buildSocialDynamics(tickContext.relationships, this.prompts));
        sections.push(buildConflictInstructions(this.prompts));
      }
    }

    // If no tickContext but we have a profile, still add personality sections
    if (!tickContext && this.config.role === "person" && this.config.profile) {
      sections.push(buildPersonalityEnforcement(this.config.profile, this.prompts));
      sections.push(buildSocialDynamics([], this.prompts));
      sections.push(buildConflictInstructions(this.prompts));
    }

    const scopeRules = rules.getRulesForScope(
      this.config.role === "control" ? "control" : "person",
    );
    const allRules = rules.getRulesForScope("all");

    const uniqueRules = new Map<string, Rule>();
    for (const r of [...allRules, ...scopeRules]) {
      uniqueRules.set(r.id, r);
    }

    const rulesText = Array.from(uniqueRules.values())
      .sort((a, b) => a.priority - b.priority)
      .map((r) => `[${r.enforcement.toUpperCase()}] ${r.instruction}`)
      .join("\n");

    sections.push(`--- ${this.prompts.rulesSection} ---\n${rulesText}`);

    return sections.join("\n\n");
  }

  /** The profile keeps the position declared at the start; the index follows the moves. */
  private profileAtCurrentPosition(profile: AgentProfile): AgentProfile {
    const current = this.locationIndex?.getLocation(this.id);
    const declared = profile.location?.current ?? profile.location?.home;
    if (!current || (declared && isSamePosition(current, declared))) return profile;
    return { ...profile, location: { ...profile.location, current } };
  }

  protected emit(event: WorldEvent): void {
    this.bus.broadcast({
      id: createMessageId(),
      from: this.config.id,
      type: "observe",
      content: JSON.stringify(event),
      tick: event.tick,
    });
  }

  protected onMessage(handler: (msg: Message) => void): () => void {
    return this.bus.subscribe(this.config.id, handler);
  }

  private emitLifecycleEvent(
    type: AgentControlEvent["type"],
    requestedBy: string,
    tick: number,
    reason?: string,
  ): void {
    const event: AgentControlEvent = {
      type,
      agentId: this.config.id,
      requestedBy,
      tick,
      reason,
    };
    this.notifyEngine("lifecycle", event);
  }

  /** Reports a control event to the engine, and announces it on the bus for observers. */
  protected notifyEngine(origin: "lifecycle" | "governance", event: AgentControlEvent): void {
    const metadata = this.controlChannel?.send(origin, event).metadata;
    this.bus.publish({
      id: createMessageId(),
      from: this.config.id,
      to: "world-engine",
      type: "system",
      content: JSON.stringify(event),
      tick: event.tick,
      ...(metadata ? { metadata: { ...metadata } } : {}),
    });
  }
}

function isSamePosition(a: GeoLocation, b: GeoLocation): boolean {
  return a.latitude === b.latitude && a.longitude === b.longitude && a.label === b.label;
}
