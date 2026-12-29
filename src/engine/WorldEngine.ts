import { LOCALES } from "../prompts/locale.js";
import { createWorldScope, DEFAULT_SEED } from "./worldScope.js";
import { assertLimit } from "../scheduling/assertLimit.js";
import { randomUUID } from "node:crypto";
import { WorldClock } from "./WorldClock.js";
import { createWorldContext } from "./WorldContext.js";
import { TurnStage } from "./internal/TurnStage.js";
import { CircularBuffer } from "./CircularBuffer.js";
import { IntraTickTimeline } from "./IntraTickTimeline.js";
import { ControlChannel } from "./ControlChannel.js";
import { WorldBootstrapper } from "./internal/WorldBootstrapper.js";
import { autoRegisterNeedsSatisfierIfNeeded } from "./internal/needsLoop.js";
import { ControlEventApplier } from "./internal/ControlEventApplier.js";
import { retireAgent } from "./internal/retireAgent.js";
import { RunJournal } from "../journal/RunJournal.js";
import { createMessageRecorder, recordEvent } from "./internal/journalWorld.js";
import { InterventionScheduler } from "./internal/InterventionScheduler.js";
import { TickOrchestrator } from "./internal/TickOrchestrator.js";
import { WorldLifecycle } from "./internal/WorldLifecycle.js";
import type {
  EventHandler,
  TickHandler,
  WorldEngineRuntime,
} from "./internal/WorldEngineRuntime.js";
import { AgentRegistry } from "../agents/AgentRegistry.js";
import { MessageBus } from "../messaging/MessageBus.js";
import { PluginRegistry, type PluginStats } from "../plugins/PluginRegistry.js";
import { LLMAdapterPool } from "../llm/LLMAdapterPool.js";
import { ActivityScheduler } from "../scheduling/ActivityScheduler.js";
import { TokenBudgetTracker } from "../scheduling/TokenBudgetTracker.js";
import { NeighborhoodManager } from "../graph/NeighborhoodManager.js";
import { ConversationManager } from "../messaging/ConversationManager.js";
import { LocationIndex } from "../location/LocationIndex.js";
import { McpClientManager } from "../mcp/McpClientManager.js";
import { StimulusBus } from "../perception/StimulusBus.js";
import { PerceptionEngine } from "../perception/PerceptionEngine.js";
import { TopicTracker } from "../perception/TopicTracker.js";
import { NeedsTracker } from "../needs/NeedsTracker.js";
import { InMemoryEntityRegistry } from "../entities/InMemoryEntityRegistry.js";
import { AffordanceResolver } from "../entities/AffordanceResolver.js";
import { privacyCompliancePlugin } from "../plugins/built-in/PrivacyCompliancePlugin.js";
import { FederationPlugin } from "../plugins/built-in/FederationPlugin.js";
import { isPositionProvider } from "../plugins/capabilities/PositionProvider.js";
import { FederationBus } from "../federation/FederationBus.js";
import type { Conversation } from "../types/ConversationTypes.js";
import type {
  WorldConfig,
  WorldContext,
  WorldStatus,
  WorldEvent,
} from "../types/WorldTypes.js";
import type { AgentConfig, AgentStatus } from "../types/AgentTypes.js";
import type { WorldSimPlugin } from "../types/PluginTypes.js";
import type { RulesContext } from "../types/RulesTypes.js";
import type { WorldIntervention } from "../types/InterventionTypes.js";
import { checkStoreScopes } from "./internal/checkStoreScopes.js";
import type { BaseAgent } from "../agents/BaseAgent.js";
import type { ConsolidationResult } from "../types/ConsolidationTypes.js";
import type { TokenUsage } from "../types/ScheduleTypes.js";
import type { TimelineMetadata } from "../types/TimelineTypes.js";

export class WorldEngine {
  private runtime: WorldEngineRuntime;
  private bootstrapper: WorldBootstrapper;
  private interventions: InterventionScheduler;
  private lifecycle: WorldLifecycle;
  private tickOrchestrator: TickOrchestrator;

  constructor(config: WorldConfig) {
    if (config.initiativeInterval != null) assertLimit("initiativeInterval", config.initiativeInterval);
    if (config.locale !== undefined && !LOCALES.includes(config.locale)) {
      throw new Error(`WorldConfig.locale is "${String(config.locale)}": use ${LOCALES.map((locale) => `"${locale}"`).join(" or ")}.`);
    }
    const timeline = new IntraTickTimeline();
    const locationIndex = new LocationIndex();
    const interaction = config.interaction;
    const perceptionEnabled = interaction?.mode === "perception";
    const retentionTicks = interaction?.stimulusRetentionTicks ?? 2;
    const stimulusBus = new StimulusBus(retentionTicks);
    const entityRegistry = new InMemoryEntityRegistry();
    const perceptionEngine = new PerceptionEngine({
      locationIndex,
      resolveEntityPosition: (id) => entityRegistry.get(id)?.position,
      ...(interaction?.defaultSenses ? { defaultSenses: interaction.defaultSenses } : {}),
    });
    const topicTracker = new TopicTracker({
      windowTicks: interaction?.topicWindowTicks ?? 5,
    });
    const needsTracker = new NeedsTracker(config.tickMinutes, config.locale);
    const affordanceResolver = new AffordanceResolver({ entityRegistry });
    if (interaction?.requirePerception && !perceptionEnabled) {
      throw new Error(
        "WorldConfig.interaction.requirePerception is true but interaction.mode is not 'perception'.",
      );
    }
    const { mode, checks } = config.governance ?? {};
    if (mode !== undefined && mode !== "observe" && mode !== "enforce") {
      throw new Error(`WorldConfig.governance.mode is "${String(mode)}": use "observe" or "enforce".`);
    }
    if (checks?.length && mode === "observe") {
      throw new Error('WorldConfig.governance.checks need governance.mode "enforce".');
    }
    const worldId = config.worldId ?? randomUUID();
    const runId = config.runId ?? randomUUID();
    const { seed = DEFAULT_SEED } = config;
    const scope = createWorldScope(runId, seed);
    // A repeated run is compared with the recording through its journal, also when it is not written.
    const journal = (config.journal ?? config.replay)
      && new RunJournal(config.journal, runId, config.privacy ? "none" : "full", () => this.runtime.clock.current());
    checkStoreScopes(config, worldId);
    const { external, ledger } = config.tools ?? {};
    if (external !== undefined && external !== "live" && external !== "replay") {
      throw new Error(`WorldConfig.tools.external is "${String(external)}": use "live" or "replay".`);
    }
    if (external === "replay" && !(ledger && config.worldId)) {
      throw new Error('WorldConfig.tools.external "replay" needs the tools.ledger and the worldId of the recorded run.');
    }
    const { tickMinutes = 1 } = config;
    if (!(tickMinutes > 0 && Number.isFinite(tickMinutes))) {
      throw new Error(`WorldConfig.tickMinutes is ${tickMinutes}: use a number of minutes greater than 0.`);
    }
    const { privateMessageTtlTicks, speechTtlTicks, maxUnread } = config.messageRouting ?? {};
    const inTicks = (minutes: number | undefined): number | undefined =>
      minutes && Math.max(1, Math.ceil(minutes / tickMinutes));
    this.runtime = {
      status: "idle",
      pluginsStarted: false,
      config,
      runId,
      scope,
      journal,
      governanceMode: "observe",
      context: createWorldContext(worldId, runId, scope.startedAt),
      agentRegistry: new AgentRegistry(),
      messageBus: new MessageBus(timeline, {
        onPublish: journal && createMessageRecorder(journal),
        privateMessageTtlTicks: inTicks(privateMessageTtlTicks),
        speechTtlTicks: inTicks(speechTtlTicks),
        stimulusTtlTicks: Math.max(1, retentionTicks - 1),
        maxUnread,
        // No content: the log is wider than the audience of a private message.
        onMessageExpired: ({ id, from, to, type }, reason) =>
          this.logEvent("message:expired", to, { messageId: id, from, type, reason }),
      }),
      controlChannel: new ControlChannel(timeline),
      timeline,
      rulesContext: null,
      pluginRegistry: new PluginRegistry((failure) => this.logEvent("plugin:error", "", failure)),
      llmPool: new LLMAdapterPool(
        config.llm,
        config.lightLlm,
        config.enableResponseCache ?? false,
        config.responseCacheTtl ?? 5,
        config.adapterFactory,
      ),
      clock: new WorldClock(),
      controlAgents: [],
      personAgents: [],
      eventLog: new CircularBuffer(config.eventLogMaxSize ?? 10_000),
      pendingAgentConfigs: [],
      tickHandlers: [],
      eventHandlers: [],
      startTasks: [],
      statusHooks: [],
      brainMemory: undefined,
      turnStage: new TurnStage(
        config.maxConcurrentAgents,
        () => scope.seed,
        journal && ((round, agents) => {
          if (agents.length > 1) journal.record("world:order", { facts: { round, agents } });
        }),
      ),
      activityScheduler: new ActivityScheduler(tickMinutes),
      tokenBudgetTracker: new TokenBudgetTracker(tickMinutes),
      neighborhoodManager: new NeighborhoodManager(tickMinutes),
      conversationManager: new ConversationManager(),
      locationIndex,
      mcpClientManager: new McpClientManager(),
      stimulusBus,
      perceptionEngine,
      topicTracker,
      needsTracker,
      entityRegistry,
      affordanceResolver,
      perceptionEnabled,
    };

    this.interventions = new InterventionScheduler(this.runtime, this.logEvent.bind(this));
    this.bootstrapper = new WorldBootstrapper(
      this.runtime,
      this.logEvent.bind(this),
      this.interventions,
    );
    const controlEventApplier = new ControlEventApplier(
      this.runtime,
      this.logEvent.bind(this),
    );
    this.tickOrchestrator = new TickOrchestrator(
      this.runtime,
      controlEventApplier,
      this.interventions,
      this.logEvent.bind(this),
    );
    this.lifecycle = new WorldLifecycle(this.runtime, {
      bootstrap: () => this.bootstrapper.bootstrap(),
      executeTick: () => this.tickOrchestrator.executeTick(),
      settle: () => this.tickOrchestrator.settleStatusHooks(),
      logEvent: this.logEvent.bind(this),
    });

    if (config.privacy) {
      this.runtime.pluginRegistry.register(
        privacyCompliancePlugin({
          privacyConfig: config.privacy,
          persistenceStore: config.persistenceStore,
        }),
      );
    }

    if (config.federation) {
      // Reuse the worldId declared on the federation node so MessageBus
      // routing and the local context agree.
      this.runtime.context.worldId = config.federation.worldNode.worldId;
      this.runtime.federationBus = new FederationBus({
        worldNode: config.federation.worldNode,
        transport: config.federation.transport,
        messageBus: this.runtime.messageBus,
        pluginRegistry: this.runtime.pluginRegistry,
        peers: config.federation.peers,
        maxInboundQueue: config.federation.maxInboundQueue,
        onArrival: journal && ((envelope) => journal.record("arrival", { facts: { from: envelope.fromWorldId, to: envelope.toAgentId }, content: { envelope } })),
        onDeparture: journal && ((envelope, { id }) => journal.record("departure", { subject: envelope.fromAgentId, facts: { messageId: id, to: `${envelope.toWorldId}:${envelope.toAgentId}` }, content: { envelope } })),
        createId: ({ id }) => this.runtime.replay?.envelopeId(id) ?? `${this.runtime.scope.runId}/${id}`,
        now: () => this.runtime.scope.startedAt,
        boundary: config.replay?.federation,
        sends: config.tools?.external !== "replay",
        replay: () => this.runtime.replay,
        getCurrentTick: () => this.runtime.clock.current(),
        hasLocalAgent: (agentId) => this.runtime.agentRegistry.get(agentId) !== undefined,
      });
      this.runtime.pluginRegistry.register(
        new FederationPlugin({
          worldId: config.federation.worldNode.worldId,
          messageBus: this.runtime.messageBus,
        }),
      );
    }
  }

  /** Returns the FederationBus when the world is part of a federation. */
  getFederationBus(): FederationBus | undefined {
    return this.runtime.federationBus;
  }

  use(plugin: WorldSimPlugin): this {
    this.runtime.pluginRegistry.register(plugin);
    return this;
  }

  addAgent(config: AgentConfig): this {
    this.runtime.pendingAgentConfigs.push(config);
    const { sleepCycle } = config.schedule ?? {};
    const { tickMinutes } = this.runtime.config;
    if (sleepCycle && tickMinutes && sleepCycle.period <= tickMinutes) {
      console.warn(
        `[WorldEngine] Agent "${config.id}": the sleepCycle of ${sleepCycle.period} minutes is not longer than a tick `
        + `(${tickMinutes} minutes). With tickMinutes, write it in minutes: a day is 1440.`,
      );
    }
    return this;
  }

  on(event: "tick", handler: TickHandler): this;
  /** Every event as it is logged. The log itself keeps only the last `eventLogMaxSize`. */
  on(event: "event", handler: EventHandler): this;
  on(event: "tick" | "event", handler: TickHandler | EventHandler): this {
    if (event === "tick") this.runtime.tickHandlers.push(handler as TickHandler);
    else if (event === "event") this.runtime.eventHandlers.push(handler as EventHandler);
    return this;
  }

  /**
   * Declares something that happens to the world from outside: a private
   * message, a public event, a change of rules, or a combination. It is applied
   * once, before the agents of its tick decide, and logged as
   * `intervention:applied` when it has taken effect.
   *
   * Declared before `start()`, it is checked there: an unknown recipient, a tick
   * past `maxTicks` or a wrong rule file makes `start()` fail before the first
   * tick. During a run a wrong recipient or tick throws here, and rules that
   * cannot be applied end the run with an error.
   */
  intervene(intervention: WorldIntervention): this {
    this.interventions.add(intervention);
    return this;
  }

  /** Adds work that must finish before tick 1. If it fails, so does `start()`. */
  beforeStart(task: () => Promise<void>): this {
    this.runtime.startTasks.push(task);
    return this;
  }

  /**
   * Runs the world. Resolves when it ends or is paused, and rejects if it
   * fails. A world runs once: while it runs, calling it again returns the same
   * run.
   */
  async start(): Promise<void> {
    await this.lifecycle.start();
  }

  /**
   * Lets the current tick finish, then closes MCP and federation connections
   * and calls `onWorldStop`. The same happens at a natural end and after an
   * error, once for each world. From a plugin or a tick handler it only asks:
   * the world closes when the tick is over.
   */
  async stop(): Promise<void> {
    await this.lifecycle.stop();
  }

  /** Resolves when no tick is running. From a plugin or a tick handler it only asks. */
  async pause(): Promise<void> {
    await this.lifecycle.pause();
  }

  /** Goes on after a pause. Resolves like {@link start}. */
  async resume(): Promise<void> {
    await this.lifecycle.resume();
  }

  agent(id: string): BaseAgent {
    return this.runtime.agentRegistry.getOrThrow(id);
  }

  pauseAgent(id: string, reason?: string): this {
    const a = this.agent(id);
    const oldStatus = a.status;
    this.runtime.controlChannel.withoutQueue(() => a.pause(this.runtime.clock.current(), "host"));

    const metadata = this.runtime.timeline.nextEvent();
    this.logEvent("agent:paused", id, { reason }, metadata);
    this.runtime.statusHooks.push(this.runtime.pluginRegistry.runHook(
      "onAgentStatusChange",
      {
        type: "agent:pause",
        agentId: id,
        requestedBy: "host",
        tick: this.runtime.clock.current(),
        reason,
        metadata,
      },
      oldStatus,
      a.status,
    ));

    return this;
  }

  resumeAgent(id: string): this {
    const a = this.agent(id);
    const oldStatus = a.status;
    this.runtime.controlChannel.withoutQueue(() => a.resume(this.runtime.clock.current(), "host"));

    const metadata = this.runtime.timeline.nextEvent();
    this.logEvent("agent:resumed", id, {}, metadata);
    this.runtime.statusHooks.push(this.runtime.pluginRegistry.runHook(
      "onAgentStatusChange",
      {
        type: "agent:resume",
        agentId: id,
        requestedBy: "host",
        tick: this.runtime.clock.current(),
        metadata,
      },
      oldStatus,
      a.status,
    ));

    return this;
  }

  stopAgent(id: string, reason?: string): this {
    const a = this.agent(id);
    const oldStatus = a.status;
    this.runtime.controlChannel.withoutQueue(() => a.stop(this.runtime.clock.current(), "host"));

    retireAgent(this.runtime, id);

    const metadata = this.runtime.timeline.nextEvent();
    this.logEvent("agent:stopped", id, { reason }, metadata);
    this.runtime.statusHooks.push(this.runtime.pluginRegistry.runHook(
      "onAgentStatusChange",
      {
        type: "agent:stop",
        agentId: id,
        requestedBy: "host",
        tick: this.runtime.clock.current(),
        reason,
        metadata,
      },
      oldStatus,
      "stopped",
    ));

    return this;
  }

  getAgentStatuses(): Record<string, AgentStatus> {
    const result: Record<string, AgentStatus> = {};
    for (const agent of this.runtime.agentRegistry.list()) {
      result[agent.id] = agent.status;
    }
    return result;
  }

  /**
   * Push a real-world GPS position for an agent.
   * If any registered plugin exposes the {@link PositionProvider} capability
   * (e.g. MovementPlugin), delegates to it so history + events are recorded.
   * Otherwise falls back to updating the LocationIndex directly.
   */
  updateAgentPosition(agentId: string, latitude: number, longitude: number, label?: string): this {
    const provider = this.runtime.pluginRegistry.getCapability(isPositionProvider);

    if (provider) {
      provider.updateRealPosition(agentId, latitude, longitude, label);
    } else {
      this.runtime.locationIndex.update(agentId, { latitude, longitude, label });
    }
    return this;
  }

  getStatus(): WorldStatus {
    return this.runtime.status;
  }

  /** Identifies this run, also in Studio and in the journal. */
  getRunId(): string {
    return this.runtime.runId;
  }

  getContext(): Readonly<WorldContext> {
    return this.runtime.context;
  }

  getConfig(): Readonly<WorldConfig> {
    return this.runtime.config;
  }

  getEventLog(): Readonly<WorldEvent[]> {
    return this.runtime.eventLog.toArray();
  }

  getAgent(id: string): BaseAgent | undefined {
    return this.runtime.agentRegistry.get(id);
  }

  getPlugin(name: string): WorldSimPlugin | undefined {
    return this.runtime.pluginRegistry.getPlugin(name);
  }

  /**
   * Ensures {@link NeedsSatisfierPlugin} is registered when perception mode
   * is on and agents have needs. Safe to call after {@link addAgent}; idempotent
   * with bootstrap auto-wiring.
   */
  ensureNeedsSatisfier(): this {
    autoRegisterNeedsSatisfierIfNeeded(
      this.runtime.config,
      this.runtime.pendingAgentConfigs,
      this.runtime.pluginRegistry,
    );
    return this;
  }

  getRulesContext(): RulesContext | null {
    return this.runtime.rulesContext;
  }

  getBrainMemory(): import("../memory/BrainMemory.js").BrainMemory | undefined {
    return this.runtime.brainMemory;
  }

  async consolidate(): Promise<ConsolidationResult[]> {
    if (!this.runtime.brainMemory) return [];
    const results: ConsolidationResult[] = [];
    const { worldId, tickCount: tick } = this.runtime.context;
    const { tickMinutes } = this.runtime.config;
    for (const agent of this.runtime.agentRegistry.list()) {
      const result = await this.runtime.brainMemory.consolidate(
        agent.id, worldId, tickMinutes ? { tick, tickMinutes } : undefined,
      );
      results.push(result);
    }
    return results;
  }

  /**
   * Creates a structured conversation between agents with turn-taking.
   */
  createConversation(
    initiatorId: string,
    participantIds: string[],
    topic?: string,
  ): Conversation {
    return this.runtime.conversationManager.startConversation(
      initiatorId,
      participantIds,
      topic,
      this.runtime.clock.current(),
    );
  }

  /**
   * Ends an active conversation.
   */
  endConversation(conversationId: string): void {
    this.runtime.conversationManager.endConversation(conversationId);
  }

  /**
   * Returns the location index for spatial queries.
   */
  getLocationIndex(): LocationIndex {
    return this.runtime.locationIndex;
  }

  /**
   * Returns the neighborhood manager.
   */
  getNeighborhoodManager(): NeighborhoodManager {
    return this.runtime.neighborhoodManager;
  }

  /**
   * Returns the conversation manager.
   */
  getConversationManager(): ConversationManager {
    return this.runtime.conversationManager;
  }

  /**
   * Returns the message bus. Useful when registering plugins (e.g. PhonePlugin)
   * that need to publish messages outside the normal agent tick.
   */
  getMessageBus(): MessageBus {
    return this.runtime.messageBus;
  }

  /**
   * Realistic Simulation primitives. Always available; behavior is opt-in
   * via `WorldConfig.interaction.mode = "perception"`.
   */
  getStimulusBus(): StimulusBus {
    return this.runtime.stimulusBus;
  }

  getPerceptionEngine(): PerceptionEngine {
    return this.runtime.perceptionEngine;
  }

  getTopicTracker(): TopicTracker {
    return this.runtime.topicTracker;
  }

  getNeedsTracker(): NeedsTracker {
    return this.runtime.needsTracker;
  }

  /**
   * Adds a non-agent entity (object, animal, signal, vehicle, ...). When
   * the perception layer is on, the entity becomes perceivable to agents
   * within range and (if it has `senses`) a perceiver itself.
   */
  addEntity(entity: import("../types/EntityTypes.js").Entity): this {
    this.runtime.entityRegistry.add(entity);
    if (this.runtime.perceptionEnabled && entity.senses && entity.senses.length > 0) {
      this.runtime.perceptionEngine.registerEntity(entity.id, entity.senses);
    }
    return this;
  }

  removeEntity(id: string): this {
    this.runtime.entityRegistry.remove(id);
    this.runtime.perceptionEngine.unregister(id);
    return this;
  }

  getEntity(id: string): import("../types/EntityTypes.js").Entity | undefined {
    return this.runtime.entityRegistry.get(id);
  }

  listEntities(filter?: { kind?: string; subKind?: string }): import("../types/EntityTypes.js").Entity[] {
    return this.runtime.entityRegistry.list(filter);
  }

  /** Calls, errors and time spent in the hooks of each plugin that has run. */
  getPluginStats(): Record<string, PluginStats> {
    return this.runtime.pluginRegistry.getStats();
  }

  getTokenUsage(agentId: string): TokenUsage | undefined {
    return this.runtime.tokenBudgetTracker.getUsage(agentId);
  }

  getAllTokenUsage(): Record<string, TokenUsage> {
    const usage: Record<string, TokenUsage> = {};
    for (const agent of this.runtime.agentRegistry.list()) {
      const tracked = this.runtime.tokenBudgetTracker.getUsage(agent.id);
      if (tracked) usage[agent.id] = tracked;
    }
    return usage;
  }

  private logEvent(
    type: string,
    agentId: string,
    payload: unknown,
    metadata?: TimelineMetadata,
  ): void {
    const event: WorldEvent = {
      type,
      tick: this.runtime.clock.current(),
      agentId,
      payload,
      timestamp: this.runtime.replay?.active ? new Date(this.runtime.scope.startedAt) : new Date(),
      metadata: metadata ?? this.runtime.timeline.nextEvent(),
    };
    this.runtime.eventLog.push(event);
    if (this.runtime.journal) recordEvent(this.runtime.journal, event);
    for (const handler of this.runtime.eventHandlers) {
      try {
        handler(event);
      } catch {
        // A listener must not change the run.
      }
    }
  }
}
