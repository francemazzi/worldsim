import { DEFAULT_LOCALE } from "../../prompts/locale.js";
import { PromotionBudget } from "../PromotionBudget.js";
import { assertLimit } from "../../scheduling/assertLimit.js";
import { RecordedEmbeddings } from "../../journal/RecordedEmbeddings.js";
import { RunReplay } from "../../journal/RunReplay.js";
import type { ReplayConfig } from "../../types/ReplayTypes.js";
import { DEFAULT_SEED, startTick } from "../worldScope.js";
import { checkReplayStores } from "./checkStoreScopes.js";
import type { AgentTool } from "../../types/PluginTypes.js";
import { checkToolEffects } from "../../tools/toolEffects.js";
import { ToolRunner } from "../../tools/ToolRunner.js";
import { describeRun, recordRules, recordWorldState } from "./journalWorld.js";
import { GovernanceGate } from "./GovernanceGate.js";
import { ControlAgent } from "../../agents/ControlAgent.js";
import { PersonAgent } from "../../agents/PersonAgent.js";
import type { AgentStoreOptions } from "../../agents/BaseAgent.js";
import type { NeighborhoodConfig } from "../../graph/NeighborhoodManager.js";
import { BrainMemory } from "../../memory/BrainMemory.js";
import { TrackingLLMAdapter } from "../../llm/TrackingLLMAdapter.js";
import { WORLD_USAGE_ID } from "../../llm/usage.js";
import { RulesLoader, buildRulesContext } from "../../rules/RulesLoader.js";
import { isConfigurablePlugin } from "../../plugins/capabilities/ConfigurablePlugin.js";
import type { InterventionScheduler } from "./InterventionScheduler.js";
import type { WorldEngineRuntime } from "./WorldEngineRuntime.js";
import type { AgentConfig } from "../../types/AgentTypes.js";
import type { GeoLocation } from "../../types/LocationTypes.js";
import type { Stimulus } from "../../types/StimulusTypes.js";
import type { SenseConfig } from "../../types/PerceptionTypes.js";
import {
  autoRegisterNeedsSatisfierIfNeeded,
  validateNeedsLoop,
} from "./needsLoop.js";
import { FINITE_RESOURCES_PLUGIN, isLimited } from "../../plugins/built-in/FiniteResourcesPlugin.js";
import { createVenueLineOfSightFilter } from "../../perception/VenueLineOfSightProvider.js";

export class WorldBootstrapper {
  constructor(
    private runtime: WorldEngineRuntime,
    private logEvent: (type: string, agentId: string, payload: unknown) => void,
    private interventions: InterventionScheduler,
  ) {}

  async bootstrap(): Promise<void> {
    this.chooseGovernanceMode();
    autoRegisterNeedsSatisfierIfNeeded(
      this.runtime.config,
      this.runtime.pendingAgentConfigs,
      this.runtime.pluginRegistry,
    );
    validateNeedsLoop(
      this.runtime.config,
      this.runtime.pendingAgentConfigs,
      this.runtime.pluginRegistry,
    );
    this.wireVenueLineOfSight();
    const { journal } = this.runtime;
    if (this.runtime.config.replay) await this.openReplay(this.runtime.config.replay);
    this.runtime.timeline.reset(0, this.runtime.scope.startedAt);
    if (journal) await journal.open(describeRun(this.runtime, journal));
    journal?.record("run:start");

    const { replay } = this.runtime;
    const { embeddingAdapter: embeddings } = this.runtime.config;
    const embeddingAdapter = embeddings && journal ? new RecordedEmbeddings(embeddings, journal, replay) : embeddings;
    const worldLlm = new TrackingLLMAdapter(
      this.runtime.llmPool.getWorldAdapter(),
      WORLD_USAGE_ID,
      this.runtime.tokenBudgetTracker,
      { model: this.runtime.config.llm.model, journal, replay },
    );
    const rulesLoader = new RulesLoader(worldLlm, this.runtime.config.locale);
    this.runtime.rulesContext = this.runtime.config.rulesPath
      ? await rulesLoader.load(this.runtime.config.rulesPath)
      : buildRulesContext([]);
    if (journal) recordRules(journal, this.runtime.rulesContext);
    await this.interventions.validate(this.runtime.rulesContext);
    for (const task of this.runtime.startTasks) await task();

    await this.configurePlugins();
    this.validatePerceptionRequirements();

    this.runtime.pluginsStarted = true;
    await this.runtime.pluginRegistry.runHook(
      "onBootstrap",
      this.runtime.context,
      this.runtime.rulesContext,
    );
    await this.runtime.pluginRegistry.runHook(
      "onRulesLoaded",
      this.runtime.rulesContext,
    );

    // Auto-compose BrainMemory if vector or persistence store is provided
    if (
      this.runtime.config.memoryStore
      && (this.runtime.config.vectorStore || this.runtime.config.persistenceStore)
    ) {
      this.runtime.brainMemory = new BrainMemory({
        memoryStore: this.runtime.config.memoryStore,
        vectorStore: this.runtime.config.vectorStore,
        persistenceStore: this.runtime.config.persistenceStore,
        embeddingAdapter,
        graphStore: this.runtime.config.graphStore,
        llm: worldLlm,
        consolidation: this.runtime.config.consolidation,
        locale: this.runtime.config.locale,
      });
    }

    const actionGate = this.runtime.governanceMode === "enforce"
      ? new GovernanceGate(this.runtime, this.hasControlAgent(), this.logEvent)
      : undefined;

    const toolRunner = new ToolRunner(this.runtime.config.tools, this.logEvent, journal, replay);
    if (replay) await toolRunner.remember(this.runtime.context.worldId, replay.unfinished);
    const tools: AgentTool[] = [];
    const { locale = DEFAULT_LOCALE } = this.runtime.config;

    const promotionBudget = this.preparePromotions();
    for (const agentConfig of this.runtime.pendingAgentConfigs) {
      const modelOf = (config: AgentConfig): TrackingLLMAdapter => new TrackingLLMAdapter(
        this.runtime.llmPool.getAdapter(config),
        config.id,
        this.runtime.tokenBudgetTracker,
        { ...this.runtime.llmPool.getDefaults(config), budget: config.tokenBudget, journal, replay },
      );
      const agentLlm = modelOf(agentConfig);
      const { promotion } = agentConfig;

      const interaction = this.runtime.config.interaction;
      const perceptionEnabled = this.runtime.perceptionEnabled;
      const storeOptions: AgentStoreOptions = {
        locale,
        memoryStore: this.runtime.config.memoryStore,
        graphStore: this.runtime.config.graphStore,
        vectorStore: this.runtime.config.vectorStore,
        persistenceStore: this.runtime.config.persistenceStore,
        embeddingAdapter,
        assetStore: this.runtime.config.assetStore,
        brainMemory: this.runtime.brainMemory,
        activityScheduler: this.runtime.activityScheduler,
        tokenBudgetTracker: this.runtime.tokenBudgetTracker,
        neighborhoodManager: this.runtime.neighborhoodManager,
        conversationManager: this.runtime.conversationManager,
        locationIndex: this.runtime.locationIndex,
        defaultBroadcastRadius: this.runtime.config.defaultBroadcastRadius,
        unroutableMessagePolicy:
          this.runtime.config.messageRouting?.unroutablePolicy,
        pluginRegistry: this.runtime.pluginRegistry,
        getWorldContext: () => this.runtime.context,
        timeline: this.runtime.timeline,
        controlChannel: this.runtime.controlChannel,
        actionGate,
        toolRunner,
        ...(promotion ? {
          promotedLlm: modelOf({ ...agentConfig, llmTier: "full", llm: promotion.llm }),
          promotionBudget,
        } : {}),
        exclusive: (agentId, work) => this.runtime.turnStage.exclusive(agentId, work),
        recordTurn: journal && ((turn) => journal.record("turn", { subject: agentConfig.id, facts: { ...turn } })),
        logDiagnostic: (type, payload) => this.logEvent(type, agentConfig.id, payload),
        responseRepairAttempts: this.runtime.config.responseRepairAttempts,
        initiativeInterval: this.runtime.config.initiativeInterval,
        ...(perceptionEnabled
          ? {
              stimulusBus: this.runtime.stimulusBus,
              perceptionEngine: this.runtime.perceptionEngine,
              perceptionFallbackToLegacy:
                interaction?.disableBroadcastFallback === false,
              topicTracker: this.runtime.topicTracker,
              needsTracker: this.runtime.needsTracker,
              affordanceResolver: this.runtime.affordanceResolver,
            }
          : {}),
      };

      if (agentConfig.role === "control") {
        const agent = new ControlAgent(
          agentConfig,
          agentLlm,
          this.runtime.messageBus,
          storeOptions,
        );
        this.runtime.controlAgents.push(agent);
        this.runtime.agentRegistry.add(agent);
      } else {
        const agent = new PersonAgent(
          agentConfig,
          agentLlm,
          this.runtime.messageBus,
          storeOptions,
        );
        const pluginTools = agentConfig.toolNames
          ? this.runtime.pluginRegistry.getToolsByNames(agentConfig.toolNames, locale)
          : this.runtime.pluginRegistry.getAllTools(locale);

        let mcpTools: AgentTool[] = [];
        if (agentConfig.mcp?.length) {
          mcpTools = await this.runtime.mcpClientManager.connectAgent(
            agentConfig.id,
            agentConfig.mcp,
            (server, connect) => toolRunner.mcpTools(this.runtime.context.worldId, agentConfig.id, server, connect),
          );
        }
        agent.setTools([...pluginTools, ...mcpTools]);
        tools.push(...pluginTools, ...mcpTools, ...agentConfig.tools ?? []);
        this.runtime.personAgents.push(agent);
        this.runtime.agentRegistry.add(agent);

        // Configure neighborhood if specified
        if (agentConfig.neighborhood) {
          const nhConfig: Partial<NeighborhoodConfig> = {};
          if (agentConfig.neighborhood.maxContacts != null) {
            nhConfig.maxContacts = agentConfig.neighborhood.maxContacts;
          }
          if (agentConfig.neighborhood.groups != null) {
            nhConfig.groups = agentConfig.neighborhood.groups;
          }
          this.runtime.neighborhoodManager.configure(agent.id, nhConfig);
        }

        // Register location if specified
        if (agentConfig.profile?.location) {
          const loc = agentConfig.profile.location.current
            ?? agentConfig.profile.location.home;
          if (loc) {
            this.runtime.locationIndex.update(agent.id, loc);
          }
        }

        // Register agent as a perceiver when the perception layer is on.
        if (perceptionEnabled) {
          this.runtime.perceptionEngine.registerAgent(
            agent.id,
            agentConfig.senses,
          );

          // Auto-initialize the agent's needs from its config or, if absent,
          // from the world-level default template. Agents without either
          // stay needs-less (length 0) which keeps `buildNeedsPrompt`
          // silent and `criticalNeeds` empty.
          if (agentConfig.needs && agentConfig.needs.needs.length > 0) {
            this.runtime.needsTracker.init(agent.id, agentConfig.needs);
          } else if (interaction?.defaultNeedsTemplate) {
            this.runtime.needsTracker.initFromTemplate(
              agent.id,
              interaction.defaultNeedsTemplate,
            );
          }
        }
      }
    }

    checkToolEffects(tools, this.runtime.config.tools?.undeclared ?? (toolRunner.replaying ? "reject" : "warn"));

    const cellSizeKm = perceptionCellSize(this.runtime);
    if (cellSizeKm) this.runtime.locationIndex.setCellSize(cellSizeKm);
    this.recordReceptionOnPublish();

    for (const ca of this.runtime.controlAgents) {
      ca.start(0);
      await ca.bootstrap(this.runtime.rulesContext);
    }

    for (const pa of this.runtime.personAgents) {
      pa.start(0);
    }
    // Starting is not a change to report.
    this.runtime.controlChannel.clear();

    // Federation: register the world node and subscribe to inbound envelopes
    // *after* agents are instantiated so the inbound handler can resolve
    // local recipients on arrival.
    if (this.runtime.federationBus) {
      await this.runtime.federationBus.start();
    }
    if (journal) await recordWorldState(this.runtime, journal);
    replay?.finish();
  }

  /** From here on the world repeats a recorded run. Refuses one that this world cannot repeat. */
  private async openReplay(config: ReplayConfig): Promise<void> {
    const { runtime } = this;
    const { context, scope, journal, pendingAgentConfigs, pluginRegistry } = runtime;
    checkReplayStores(runtime.config, runtime.runId);
    const replay = await RunReplay.open(config);
    const { manifest } = replay;
    if (manifest.worldId !== context.worldId) {
      throw new Error(`The recorded run is of world "${manifest.worldId}", and this world is "${context.worldId}".`);
    }
    const here = new Set(pluginRegistry.getAll().map(({ name }) => name));
    const missing = manifest.plugins.filter(({ name }) => !here.has(name)).map(({ name, version }) => `${name} ${version}`);
    if (missing.length > 0) throw new Error(`The recorded run had plugins that this world does not have: ${missing.join(", ")}.`);
    const [recorded, now] = [manifest.agents, pendingAgentConfigs].map((agents) => agents.map(({ id }) => id).sort().join(", "));
    if (recorded !== now) throw new Error(`The recorded run had the agents ${recorded}, and this world has ${now}.`);

    const boundary = config.federation?.worlds[context.worldId];
    if (config.federation && !(boundary?.runId === manifest.runId && boundary.tick === replay.until && replay.goesLive)) {
      throw new Error(
        `The boundary in WorldConfig.replay.federation ${boundary ? `has "${context.worldId}" at tick ${boundary.tick} of the run ${boundary.runId}, going live` : `does not have "${context.worldId}"`}. `
        + `This replay is of the run ${manifest.runId} up to tick ${replay.until}. Use what planFederationResume() gives, as it is.`,
      );
    }

    replay.clean = (text) => journal!.clean(text);
    journal!.observer = (entry) => replay.observe(entry);
    runtime.replay = replay;
    scope.runId = manifest.runId;
    scope.seed = String(manifest.config["seed"] ?? DEFAULT_SEED);
    await replay.begin(0);
    startTick(scope, 0, replay.startedAt);
    context.startedAt = replay.startedAt;
  }

  /**
   * Invokes `onRuntimeReady` on every plugin that exposes the
   * {@link ConfigurablePlugin} capability, passing them the runtime context
   * (agent registry, asset store, world config). This replaces the previous
   * hard-coded `instanceof MovementPlugin` wiring and lets third-party
   * plugins participate in the same post-bootstrap configuration flow.
   */
  private async configurePlugins(): Promise<void> {
    const limited = this.runtime.entityRegistry.list().find(isLimited);
    if (limited && !this.runtime.pluginRegistry.getAll().some(({ name }) => name === FINITE_RESOURCES_PLUGIN)) {
      throw new Error(`Entity "${limited.id}" has limited uses. Add engine.use(new FiniteResourcesPlugin()).`);
    }
    const configurables = this.runtime.pluginRegistry.getCapabilities(
      isConfigurablePlugin,
    );
    for (const plugin of configurables) {
      await plugin.onRuntimeReady({
        agentRegistry: this.runtime.agentRegistry,
        locationIndex: this.runtime.locationIndex,
        assetStore: this.runtime.config.assetStore,
        entityRegistry: this.runtime.entityRegistry,
        config: this.runtime.config,
        needsTracker: this.runtime.needsTracker,
        topicTracker: this.runtime.topicTracker,
        stimulusBus: this.runtime.stimulusBus,
        activityScheduler: this.runtime.activityScheduler,
      });
    }
  }

  /** From here on every stimulus is received, or not, at the moment it is emitted. */
  private recordReceptionOnPublish(): void {
    if (!this.runtime.perceptionEnabled) return;
    const { stimulusBus, perceptionEngine, journal } = this.runtime;
    const receive = (stim: Stimulus): void => {
      perceptionEngine.recordReception(stim);
      if (!journal) return;
      const { id, kind, channel, source, tick: _tick, ...content } = stim;
      journal.record("stimulus", {
        subject: source.id,
        facts: { stimulusId: id, kind, channel, actionId: stim.metadata?.["actionId"], receivedBy: [...perceptionEngine.perceiveStimulus(stim).keys()], missedBy: perceptionEngine.missedBy(stim) },
        content,
      });
    };
    for (const tick of stimulusBus.getRetainedTicks()) {
      for (const stim of stimulusBus.getForTick(tick)) receive(stim);
    }
    stimulusBus.setPublishListener(receive);
  }

  private hasControlAgent(): boolean {
    return this.runtime.pendingAgentConfigs.some(({ role }) => role === "control");
  }

  /** Not in the constructor, because agents are added after it. */
  private chooseGovernanceMode(): void {
    const { mode, checks } = this.runtime.config.governance ?? {};
    this.runtime.governanceMode = mode ?? (this.hasControlAgent() ? "enforce" : "observe");
    if (checks?.length && this.runtime.governanceMode === "observe") {
      throw new Error('WorldConfig.governance.checks need governance.mode "enforce" in a world without a control agent.');
    }
  }

  private wireVenueLineOfSight(): void {
    if (!this.runtime.perceptionEnabled) return;
    const shared = this.runtime.config.interaction?.sharedVenueLabels;
    if (!shared || shared.length === 0) return;
    const filter = createVenueLineOfSightFilter(
      this.runtime.locationIndex,
      shared,
    );
    this.runtime.perceptionEngine.addFilter(filter);
  }

  private preparePromotions(): PromotionBudget | undefined {
    const { promotions } = this.runtime.config;
    for (const { id, role, policy, promotion } of this.runtime.pendingAgentConfigs) {
      if (role !== "person" && (policy || promotion)) {
        throw new Error(`Agent "${id}": only persons can have a policy or a promotion.`);
      }
      if (!promotion) continue;
      assertLimit(`Agent "${id}": promotion.ticks`, promotion.ticks);
      if (promotion.maxTimes !== undefined) assertLimit(`Agent "${id}": promotion.maxTimes`, promotion.maxTimes);
      if (!promotions) {
        throw new Error(`Agent "${id}" can be promoted: set WorldConfig.promotions.maxAtOnce, which limits what promotions can cost.`);
      }
    }
    return promotions && new PromotionBudget(promotions);
  }

  private validatePerceptionRequirements(): void {
    const interaction = this.runtime.config.interaction;
    if (!interaction || !this.runtime.perceptionEnabled) return;
    if (!interaction.requirePerception) {
      this.warnAboutMissingPositions(interaction.defaultSenses);
      return;
    }

    const invalidAgents: string[] = [];
    for (const agent of this.runtime.pendingAgentConfigs) {
      if (agent.role !== "person") continue;
      const senses = effectiveSenses(agent, interaction.defaultSenses);
      // An explicit empty list is a choice: this agent perceives nothing.
      if (agent.senses?.length === 0) continue;
      if (!hasUsefulPerceptionSense(senses)) {
        invalidAgents.push(`${agent.id}: no usable senses`);
        continue;
      }
      if (!requiresPosition(senses)) continue;
      const position = this.startingPosition(agent);
      if (!position) {
        invalidAgents.push(`${agent.id}: missing profile.location`);
      } else if (!isValidPosition(position)) {
        invalidAgents.push(
          `${agent.id}: invalid coordinates ${position.latitude}, ${position.longitude}`,
        );
      }
    }

    if (invalidAgents.length > 0) {
      throw new Error(
        "WorldConfig.interaction.requirePerception is true but perception is not fully configured: " +
          invalidAgents.join("; "),
      );
    }
  }

  private warnAboutMissingPositions(defaultSenses: SenseConfig[] | undefined): void {
    const ids = this.runtime.pendingAgentConfigs
      .filter((agent) =>
        agent.role === "person"
        && requiresPosition(effectiveSenses(agent, defaultSenses))
        && !this.startingPosition(agent))
      .map((agent) => agent.id);
    if (ids.length === 0) return;
    console.warn(
      `[WorldEngine] Without a position these agents hear, see, smell and touch nothing: ${ids.join(", ")}. ` +
        "Set profile.location.current, or interaction.requirePerception to refuse to start.",
    );
  }

  private startingPosition(agent: AgentConfig): GeoLocation | undefined {
    const location = agent.profile?.location;
    return location?.current ?? location?.home ?? this.runtime.locationIndex.getLocation(agent.id);
  }
}

/** Every radius search of the world benefits, but most of them come from perception. */
function perceptionCellSize(runtime: WorldEngineRuntime): number | undefined {
  return runtime.perceptionEnabled ? runtime.perceptionEngine.suggestCellSizeKm() : undefined;
}

function effectiveSenses(
  agent: AgentConfig,
  defaultSenses: SenseConfig[] | undefined,
): SenseConfig[] {
  return agent.senses != null ? agent.senses : (defaultSenses ?? []);
}

function hasUsefulPerceptionSense(senses: SenseConfig[]): boolean {
  return senses.some((sense) => sense.channel !== "language");
}

function requiresPosition(senses: SenseConfig[]): boolean {
  return senses.some((sense) =>
    sense.channel === "sound"
    || sense.channel === "sight"
    || sense.channel === "smell"
    || sense.channel === "touch",
  );
}

function isValidPosition({ latitude, longitude }: GeoLocation): boolean {
  return Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}
