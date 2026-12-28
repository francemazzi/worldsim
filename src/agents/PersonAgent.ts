import { createRecordId, worldNow } from "../engine/worldScope.js";
import { BaseAgent } from "./BaseAgent.js";
import type { AgentStoreOptions, TickContext } from "./BaseAgent.js";
import type { AgentDiagnosticsDeps, TurnRecord } from "./internal/AgentDeps.js";
import {
  parseAgentAction,
  applyEnergyDecay,
} from "./internal/ActionParser.js";
import type { ParsedAction } from "./internal/ActionParser.js";
import { cloneValue } from "./internal/cloneState.js";
import type { ActionGate } from "./internal/ActionGate.js";
import { DecidedAnswer } from "./internal/DecidedAnswer.js";
import { MessageRouter } from "./internal/MessageRouter.js";
import { TickContextLoader } from "./internal/TickContextLoader.js";
import type { AgentTurn } from "../graph/AgentGraph.js";
import { runAgentTurn } from "../graph/AgentGraph.js";
import {
  buildPerceptsPrompt,
  buildTopicContextPrompt,
  buildNeedsPrompt,
  buildAffordancesPrompt,
  buildDynamicGoalsPrompt,
} from "./ProfilePromptBuilder.js";
import { AttentionPolicy } from "../perception/AttentionPolicy.js";
import type { RankedPercept } from "../perception/AttentionPolicy.js";
import type { Topic } from "../perception/TopicTracker.js";
import type { TopicTracker } from "../perception/TopicTracker.js";
import type { StimulusBus } from "../perception/StimulusBus.js";
import type { PerceptionEngine } from "../perception/PerceptionEngine.js";
import type { ToolRunner } from "../tools/ToolRunner.js";
import { recordRelationshipEvidence } from "../graph/relationshipEvidence.js";
import { withoutUnintelligibleContent } from "../perception/intelligibility.js";
import type { Percept } from "../types/PerceptionTypes.js";
import type { NeedsTracker } from "../needs/NeedsTracker.js";
import type { AffordanceResolver } from "../entities/AffordanceResolver.js";
import type { MessageBus } from "../messaging/MessageBus.js";
import { isPrivateMessage, type Message } from "../messaging/Message.js";
import type { LLMAdapter, LLMResponse } from "../llm/LLMAdapter.js";
import { assertLimit } from "../scheduling/assertLimit.js";
import { TokenBudgetExceededError } from "../scheduling/TokenBudgetTracker.js";
import type { AgentConfig, AgentAction, AgentMessage, AgentInternalState } from "../types/AgentTypes.js";
import type { WorldContext } from "../types/WorldTypes.js";
import type { RulesContext } from "../types/RulesTypes.js";
import type { AgentTool } from "../types/PluginTypes.js";
import type { AgentPolicy, TurnView } from "../types/PolicyTypes.js";
import type { PromotionBudget } from "../engine/PromotionBudget.js";
import type { ActionProposal } from "../types/GovernanceTypes.js";
import type { Relationship } from "../types/GraphTypes.js";
import type { TimelineMetadata } from "../types/TimelineTypes.js";

/** After how many quiet ticks an agent thinks on its own initiative, in perception mode. */
export const DEFAULT_INITIATIVE_INTERVAL = 5;

export class PersonAgent extends BaseAgent {
  private iterationsPerTick: number;
  private externalTools: AgentTool[] = [];
  private messageRouter: MessageRouter;
  private contextLoader: TickContextLoader;
  private stimulusBus?: StimulusBus | undefined;
  private perceptionEngine?: PerceptionEngine | undefined;
  private lastAction = { tick: 0, count: 0 };
  private topicTracker?: TopicTracker | undefined;
  private needsTracker?: NeedsTracker | undefined;
  private affordanceResolver?: AffordanceResolver | undefined;
  private attentionPolicy?: AttentionPolicy | undefined;
  private pluginRegistry?: AgentStoreOptions["pluginRegistry"];
  private getWorldContext?: (() => WorldContext) | undefined;
  private logDiagnostic: AgentDiagnosticsDeps["logDiagnostic"];
  private readonly recordTurn: AgentDiagnosticsDeps["recordTurn"];
  private ignored: TurnRecord["ignored"] = { attention: [], plugin: [] };
  private responseRepairAttempts: number;
  private readonly initiativeInterval: number;
  /** From this tick on the agent thinks even if nothing happens. It does so at its first one. */
  private nextInitiativeTick = 0;
  /** The rules it last thought about. New ones are news. */
  private knownRules: RulesContext | undefined;
  private recentPerceivedStimulusIds: string[] = [];
  /** Speech this agent attended to and understood, not yet counted in its relationships. */
  private heardPercepts: Percept[] = [];
  /** Messages and stimuli of what it said last, to recognise the answers. */
  private spokenIds: string[] = [];
  private readonly topicParticipants: Map<string, Set<string>> = new Map();
  private actionGate?: ActionGate | undefined;
  private toolRunner?: ToolRunner | undefined;
  private readonly exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  private readMessages: Message[] = [];
  /** Rejected actions the agent has not been told about for a whole tick yet. */
  private rejections: { tick: number; text: string; action: string; reason: string }[] = [];
  private toolResults: unknown[] = [];
  private readonly promotedLlm?: LLMAdapter | undefined;
  private readonly promotionBudget?: PromotionBudget | undefined;
  /** The tick in which it is back from its promotion. */
  private promotedUntil: number | undefined;
  private timesPromoted = 0;
  private lastRefusal: string | undefined;

  constructor(
    config: AgentConfig,
    llm: LLMAdapter,
    bus: MessageBus,
    options?: AgentStoreOptions,
  ) {
    super(config, llm, bus, options);
    this.iterationsPerTick = config.iterationsPerTick ?? 1;

    this.messageRouter = new MessageRouter(bus, {
      conversationManager: options?.conversationManager,
      neighborhoodManager: options?.neighborhoodManager,
      graphStore: options?.graphStore,
      locationIndex: options?.locationIndex,
      defaultBroadcastRadius: options?.defaultBroadcastRadius,
      unroutableMessagePolicy: options?.unroutableMessagePolicy,
      stimulusBus: options?.stimulusBus,
      perceptionEngine: options?.perceptionEngine,
      topicTracker: options?.topicTracker,
      pluginRegistry: options?.pluginRegistry,
      getWorldContext: options?.getWorldContext,
      perceptionFallbackToLegacy: options?.perceptionFallbackToLegacy,
    });

    this.stimulusBus = options?.stimulusBus;
    this.perceptionEngine = options?.perceptionEngine;
    this.topicTracker = options?.topicTracker;
    this.needsTracker = options?.needsTracker;
    this.affordanceResolver = options?.affordanceResolver;
    this.pluginRegistry = options?.pluginRegistry;
    this.getWorldContext = options?.getWorldContext;
    this.logDiagnostic = options?.logDiagnostic;
    this.recordTurn = options?.recordTurn;
    this.responseRepairAttempts = options?.responseRepairAttempts ?? 0;
    this.actionGate = options?.actionGate;
    this.toolRunner = options?.toolRunner;
    this.promotedLlm = options?.promotedLlm;
    this.promotionBudget = options?.promotionBudget;
    const { exclusive } = options ?? {};
    this.exclusive = exclusive ? (work) => exclusive(this.id, work) : (work) => work();
    // Without perception an agent that skips a turn may never hear what is said during it.
    this.initiativeInterval = config.initiativeInterval ?? options?.initiativeInterval
      ?? (options?.perceptionEngine ? DEFAULT_INITIATIVE_INTERVAL : 1);
    assertLimit("initiativeInterval", this.initiativeInterval);

    if (this.perceptionEngine && this.stimulusBus) {
      this.attentionPolicy = new AttentionPolicy();
    }

    this.contextLoader = new TickContextLoader(config.id, bus, {
      memoryStore: options?.memoryStore,
      graphStore: options?.graphStore,
      assetStore: options?.assetStore,
      brainMemory: options?.brainMemory,
      conversationManager: options?.conversationManager,
      perceptionEngine: options?.perceptionEngine,
      stimulusBus: options?.stimulusBus,
      needsTracker: options?.needsTracker,
    });
  }

  setTools(pluginTools: AgentTool[]): void {
    const configTools = this.config.tools ?? [];
    const toolMap = new Map<string, AgentTool>();
    for (const t of pluginTools) toolMap.set(t.name, t);
    for (const t of configTools) toolMap.set(t.name, t);
    this.externalTools = Array.from(toolMap.values());
  }

  /**
   * Builds the full agent context for chat mode, including memories and relationships.
   */
  override async buildChatContext(
    rules: RulesContext,
  ): Promise<{ systemPrompt: string; state: AgentInternalState }> {
    const tickContext = await this.gatherTickContext(this.getWorldContext?.().worldId);
    const systemPrompt = this.buildSystemPrompt(rules, tickContext);
    return { systemPrompt, state: cloneValue(this.internalState) };
  }

  async tick(ctx: WorldContext, rules: RulesContext): Promise<AgentAction[]> {
    this.endPromotion(ctx.tickCount);
    if (this.shouldSkipTick(ctx.tickCount)) return [];

    // Idle agent optimization: skip LLM call if no stimulus
    if (!this.config.alwaysThink && this.isIdle(ctx.tickCount)) {
      return this.passTick("observe", "resting", { energy: Math.min(100, this.internalState.energy + 5) }, ctx);
    }

    // Cheap facts first. Memories and tools are only for the agents that will decide something.
    let degraded = this.thinksWithLess();
    const wanted = this.isWanted(ctx.tickCount) || rules !== this.knownRules;
    const mayAttend = this.mayAttend(ctx.tickCount);
    if (!wanted && !mayAttend) return this.passTick("perceive", "quiet", undefined, ctx);

    let relationships = await this.contextLoader.loadRelationships(degraded);
    let attended: RankedPercept[] | undefined;
    if (mayAttend) {
      const known = new Set(this.recentPerceivedStimulusIds);
      attended = await this.computeAttendedPercepts(ctx.tickCount, relationships);
      const isNews = attended.some(({ percept }) => !known.has(percept.stimulus.id));
      if (!wanted && !isNews) return this.passTick("perceive", "quiet", undefined, ctx);
    }

    if (this.mayBePromoted()) {
      attended ??= await this.computeAttendedPercepts(ctx.tickCount, relationships);
      const promoted = await this.considerPromotion(this.viewTurn(
        ctx.tickCount, this.bus.getMessages(this.id, ctx.tickCount), attended, relationships,
      ));
      if (promoted && degraded !== this.thinksWithLess()) {
        degraded = this.thinksWithLess();
        relationships = await this.contextLoader.loadRelationships(degraded);
      }
    }

    // Memories are only for a model.
    const tickContext = this.policy
      ? { memories: [], relationships }
      : await this.contextLoader.load(degraded, this.describeCurrentSituation(), ctx.worldId, relationships);
    const actions: AgentAction[] = [];
    let passed: AgentAction[] = [];
    let toldAboutRejections = false;

    for (let i = 0; i < this.iterationsPerTick; i++) {
      if (!this.isActive) break;

      // Check token budget before each iteration
      if (this.tokenBudgetTracker && i > 0) {
        const budgetResult = this.tokenBudgetTracker.canProceed(this.id, this.tokenBudget());
        if (!budgetResult.allowed) break;
      }

      // Check conversation turn-taking
      if (this.conversationManager) {
        const canSpeakResult = this.conversationManager.canSpeak(this.id);
        if (!canSpeakResult.allowed) {
          // Agent is in a conversation but it's not their turn — skip speaking
          break;
        }
      }

      const incomingMessages = this.bus.getMessages(this.id, ctx.tickCount);
      let turn: Turn | undefined;
      try {
        attended ??= await this.computeAttendedPercepts(ctx.tickCount, relationships);
        const messages = incomingMessages.filter((message) => !this.isAlsoPercept(message));
        this.recordTurn?.({
          round: i,
          firstAction: this.lastAction.tick === ctx.tickCount ? this.lastAction.count + 1 : 1,
          messages: messages.map(({ id }) => id),
          percepts: attended.map(({ percept }) => percept.stimulus.id),
          ignored: this.ignored,
        });
        if (this.pluginRegistry?.hasHook("onTurnInput")) {
          await this.pluginRegistry.runHook("onTurnInput", this.id, {
            messages,
            percepts: attended.map(({ percept }) => percept),
          }, ctx);
        }
        turn = await this.singleIteration(ctx, rules, incomingMessages, i, tickContext, attended);
        attended = undefined;
        this.nextInitiativeTick = ctx.tickCount + (this.policy ? this.config.initiativeInterval ?? 1 : this.initiativeInterval);
        this.knownRules = rules;
      } catch (error) {
        if (!(error instanceof TokenBudgetExceededError)) throw error;
        // Private messages stay unread, for when it can think again.
        this.logDiagnostic?.("budget:exhausted", { reason: error.message });
        break;
      }
      toldAboutRejections = true;
      this.bus.markRead(this.id, incomingMessages);
      this.readMessages.push(...incomingMessages);
      if (!turn) {
        passed = await this.passTick("perceive", "quiet", undefined, ctx);
        break;
      }
      actions.push(...await this.commit(turn, incomingMessages, i, ctx));

      // Advance conversation turn if applicable
      if (this.conversationManager) {
        const conv = this.conversationManager.getConversationForAgent(this.id);
        if (conv) {
          this.conversationManager.advanceTurn(conv.id, this.id, ctx.tickCount);
        }
      }
    }

    if (toldAboutRejections) {
      this.rejections = this.rejections.filter((rejection) => rejection.tick === ctx.tickCount);
    }

    // Record action in activity scheduler
    if (this.activityScheduler && actions.length > 0) {
      this.activityScheduler.recordAction(this.id, ctx.tickCount);
    }

    await this.persistActions(actions, ctx);
    await this.updateRelationships(ctx);

    // Note: decay/prune is now handled in batch by TickOrchestrator post-tick phase

    return [...actions, ...passed];
  }

  /** What decides in place of the model, unless the agent has been promoted. */
  private get policy(): AgentPolicy | undefined {
    return this.promotedUntil === undefined ? this.config.policy : undefined;
  }

  private thinksWithLess(): boolean {
    return this.isDegraded() || (this.config.llmTier === "light" && this.promotedUntil === undefined);
  }

  /** Rules cost no tokens, so an agent that follows them goes on when its budget is over. */
  protected override tokenBudget(): AgentConfig["tokenBudget"] {
    return this.policy ? undefined : this.config.tokenBudget;
  }

  private mayBePromoted(): boolean {
    const { promotion } = this.config;
    return promotion !== undefined && this.promotedUntil === undefined
      && this.timesPromoted < (promotion.maxTimes ?? 1) && this.hasTokens();
  }

  private hasTokens(): boolean {
    return this.tokenBudgetTracker?.canProceed(this.id, this.config.tokenBudget).allowed ?? true;
  }

  /** The agents that ask in the same tick are served in the order in which they act. */
  private async considerPromotion(view: TurnView): Promise<boolean> {
    const { when, ticks } = this.config.promotion!;
    const reason = when(view);
    if (reason === undefined) {
      this.lastRefusal = undefined;
      return false;
    }
    return this.exclusive(async () => {
      const untilTick = view.tick + ticks;
      const refusedBecause = this.promotionBudget?.take(this.id, view.tick, untilTick);
      if (refusedBecause !== undefined) {
        if (this.lastRefusal !== refusedBecause) this.logDiagnostic?.("agent:promotion-refused", { reason, refusedBecause });
        this.lastRefusal = refusedBecause;
        return false;
      }
      this.promotedUntil = untilTick;
      this.timesPromoted++;
      this.lastRefusal = undefined;
      this.logDiagnostic?.("agent:promoted", { reason, untilTick });
      return true;
    });
  }

  private endPromotion(tick: number): void {
    if (this.promotedUntil === undefined) return;
    const budgetIsOver = this.config.policy !== undefined && !this.hasTokens();
    if (tick < this.promotedUntil && !budgetIsOver) return;
    this.logDiagnostic?.("agent:promotion-ended", { reason: tick < this.promotedUntil ? "budget" : "time" });
    this.promotedUntil = undefined;
    this.nextInitiativeTick = tick;
    this.promotionBudget?.giveBack(this.id);
  }

  private viewTurn(
    tick: number,
    messages: Message[],
    attended: RankedPercept[],
    relationships: Relationship[],
  ): TurnView {
    return cloneValue({
      agentId: this.id,
      tick,
      profile: this.config.profile,
      location: this.locationIndex?.getLocation(this.id),
      state: this.internalState,
      messages: messages.filter((message) => !this.isAlsoPercept(message)),
      percepts: attended.map(({ percept }) => withoutUnintelligibleContent(percept)),
      relationships,
      needs: this.needsTracker?.get(this.id),
      toolResults: this.toolResults,
      rejections: this.rejections.map(({ action, reason }) => ({ action, reason })),
    });
  }

  /**
   * Makes a turn take effect: the state first, then who notices the actions. With a gate only what
   * it allows takes effect. Returns the actions that did.
   */
  private async commit(
    turn: Turn,
    incomingMessages: Message[],
    round: number,
    ctx: WorldContext,
  ): Promise<AgentAction[]> {
    for (const action of turn.actions) action.actionId ??= this.nextActionId(action.tick);
    // When it acts, not when it stops thinking: that depends on how fast the model answers.
    const time = (action: AgentAction): TimelineMetadata => this.timingOf(action, incomingMessages, round);
    const stamp = (action: AgentAction): AgentAction => Object.assign(action, { metadata: { ...action.metadata, ...time(action) } });

    if (!this.actionGate) {
      return this.exclusive(async () => {
        turn.actions.forEach(stamp);
        if (turn.stateDelta) this.updateInternalState(turn.stateDelta);
        for (const action of turn.actions) await this.publishAction(action, ctx);
        return turn.actions;
      });
    }

    const gate = this.actionGate;
    // The tools were reviewed before they ran. What the agent says or does next is still a proposal.
    const intended = turn.actions.find((action) => action.actionType !== "tool_call");
    const ran = turn.actions.filter((action) => action !== intended);
    const committed = ran.length === 0 ? [] : await this.exclusive(async () => {
      const recorded: AgentAction[] = [];
      for (const action of ran) recorded.push(await gate.record(stamp(action)));
      return recorded;
    });
    if (!intended) {
      if (turn.stateDelta) this.updateInternalState(turn.stateDelta);
      return committed;
    }
    const [decide] = await gate.review([{
      proposal: {
        ...this.proposalBase(ctx.tickCount, round, incomingMessages, turn.perceivedIds),
        actionId: intended.actionId!,
        intent: { actionType: intended.actionType, payload: intended.payload, metadata: intended.metadata },
        stateDelta: turn.stateDelta,
      },
    }]);
    return this.exclusive(async () => {
      const decision = await decide?.(time(intended));
      if (!decision?.allowed) {
        this.rememberRejection(ctx.tickCount, intended.actionType, intended.payload, decision?.reason);
        return committed;
      }
      if (turn.stateDelta) this.updateInternalState(turn.stateDelta);
      await this.publishAction(decision.action, ctx);
      await gate.committed(decision.action);
      return [...committed, decision.action];
    });
  }

  private proposalBase(
    tick: number,
    round: number,
    messages: Message[],
    perceivedIds: string[],
  ): Pick<ActionProposal, "actorId" | "tick" | "round" | "observedIds"> {
    return { actorId: this.id, tick, round, observedIds: [...messages.map((m) => m.id), ...perceivedIds] };
  }

  private rememberRejection(tick: number, what: string, payload: unknown, reason = "nessuna decisione"): void {
    this.rejections.push({ tick, action: what, reason, text: `- ${what} ${excerpt(JSON.stringify(payload) ?? "")}. Motivo: ${reason}` });
  }

  /** Asks the gate about the tool calls of one round, before any of them runs. */
  private reviewToolCalls(
    gate: ActionGate,
    base: Omit<ActionProposal, "actionId" | "intent">,
    warnings: NonNullable<AgentAction["governance"]>[],
  ): NonNullable<AgentTurn["reviewToolCalls"]> {
    return async (calls) => {
      const decisions = await gate.review(calls.map(({ tool, input }) => ({
        tool,
        proposal: {
          ...base,
          actionId: this.nextActionId(base.tick),
          intent: { actionType: "tool_call" as const, payload: { toolName: tool.name, input } },
        },
      })));
      return decisions.map((decide, i) => async () => {
        const decision = await decide();
        if (!decision.allowed) {
          this.rememberRejection(base.tick, calls[i]!.tool.name, calls[i]!.input, decision.reason);
          return decision;
        }
        if (decision.action.governance) warnings.push(decision.action.governance);
        return { allowed: true, input: (decision.action.payload as { input: unknown }).input };
      });
    };
  }

  /**
   * Hands the action to the MessageRouter, which decides who notices it.
   */
  private async publishAction(action: AgentAction, ctx: WorldContext): Promise<void> {
    const receipt = await this.messageRouter.dispatch(
      this.id,
      action,
      ctx.tickCount,
      this.config.neighborhood != null,
    );
    if (!receipt) return;
    const { stimulusId } = receipt.metadata ?? {};
    this.spokenIds = [...this.spokenIds, receipt.messageId, ...(stimulusId ? [stimulusId] : [])].slice(-50);
  }

  private nextActionId(tick: number): string {
    if (tick !== this.lastAction.tick) this.lastAction = { tick, count: 0 };
    this.lastAction.count++;
    return `${this.id}:${tick}:${this.lastAction.count}`;
  }

  private timingOf(
    action: AgentAction,
    observedMessages: Message[],
    iterationIndex: number,
  ): TimelineMetadata {
    const observedMessageIds = observedMessages.map((m) => m.id);
    const causalMetadata = { actionId: action.actionId, ...(observedMessageIds.length > 0 ? { observedMessageIds } : {}) };

    if (!this.timeline) return causalMetadata;

    return {
      ...this.timeline.reserveAction({
        agentId: this.id,
        actionType: action.actionType,
        // Offsets restart every tick: an older message does not delay this action.
        observedMessages: observedMessages.filter((m) => m.tick === action.tick),
        iterationIndex,
        thinkingDelayMs: this.config.thinkingDelayMs,
      }),
      ...causalMetadata,
    };
  }

  private async gatherTickContext(worldId: string | undefined): Promise<TickContext> {
    return this.contextLoader.load(this.thinksWithLess(), this.describeCurrentSituation(), worldId);
  }

  /** Must the agent think, whatever it perceives? */
  private isWanted(tick: number): boolean {
    return this.config.alwaysThink === true
      || tick >= this.nextInitiativeTick
      || this.rejections.length > 0
      || this.contextLoader.isWanted(tick);
  }

  /** Does the agent perceive anything it has not attended to yet? */
  private mayAttend(tick: number): boolean {
    // A plugin may add percepts of its own.
    if (this.pluginRegistry?.hasHook("onPerceptsGathered")) return true;
    const known = new Set(this.recentPerceivedStimulusIds);
    return this.perceiveRetained(tick).some(({ stimulus }) => !known.has(stimulus.id));
  }

  /** Nothing to decide: time goes on without asking the model. */
  private async passTick(
    actionType: "observe" | "perceive",
    status: "resting" | "quiet",
    stateDelta: Partial<AgentInternalState> | undefined,
    ctx: WorldContext,
  ): Promise<AgentAction[]> {
    const action: AgentAction = { agentId: this.id, actionType, payload: { status }, tick: ctx.tickCount };
    const committed = await this.commit({ actions: [action], stateDelta, perceivedIds: [] }, [], 0, ctx);
    if (status === "resting") this.activityScheduler?.recordAction(this.id, ctx.tickCount);
    return committed;
  }

  /**
   * Lightweight check: does this agent have any stimulus worth an LLM call?
   * If idle, we skip the expensive LLM call and return a "rest" action.
   */
  private isIdle(tick: number): boolean {
    return this.rejections.length === 0 && this.contextLoader.isIdle(tick, this.internalState);
  }

  private describeCurrentSituation(): string {
    const parts: string[] = [];
    parts.push(`mood: ${this.internalState.mood}`);
    parts.push(`energy: ${this.internalState.energy}`);
    if (this.internalState.goals.length > 0) {
      parts.push(`goals: ${this.internalState.goals.join(", ")}`);
    }
    return parts.join("; ");
  }

  private async persistActions(
    actions: AgentAction[],
    ctx: WorldContext,
  ): Promise<void> {
    if (actions.length === 0) return;
    if (!this.brainMemory && !this.memoryStore) return;

    const entries = actions.map((a) => ({
      id: createRecordId("memory"),
      agentId: this.id,
      tick: ctx.tickCount,
      type: "action" as const,
      content: JSON.stringify(a.payload),
      timestamp: worldNow(),
    }));

    if (this.brainMemory) {
      const { primary, projection } = await this.brainMemory.saveBatch(entries, ctx.worldId);
      this.reportFailedWrite("memory:write-failed", entries, primary);
      this.reportFailedWrite("memory:projection-failed", entries, projection);
    } else if (this.memoryStore) {
      await this.memoryStore.saveBatch(entries);
    }
  }

  private reportFailedWrite(
    type: "memory:write-failed" | "memory:projection-failed",
    entries: { id: string }[],
    errors: unknown[],
  ): void {
    if (errors.length === 0) return;
    this.logDiagnostic?.(type, {
      entryIds: entries.map((entry) => entry.id),
      errors: errors.map((error) => (error instanceof Error ? error.message : String(error))),
    });
  }

  /**
   * Familiarity grows with who the agent heard and understood, trust only with who answered it.
   */
  private async updateRelationships(ctx: WorldContext): Promise<void> {
    const heard = this.heardPercepts.splice(0);
    if (!this.graphStore) return;

    const answeredBy = new Map<string, boolean>();
    const add = (speaker: string, answered: boolean) => {
      if (speaker && speaker !== this.id) answeredBy.set(speaker, answered || (answeredBy.get(speaker) ?? false));
    };
    for (const { stimulus } of heard) {
      add(stimulus.source.id, this.spokenIds.includes(stimulus.causedByStimulusId ?? ""));
    }
    for (const msg of this.readMessages.splice(0)) {
      // A message with a stimulus is the copy of a percept.
      if (msg.type !== "speak" || msg.metadata?.stimulusId != null) continue;
      add(msg.from, this.isAddressedToMe(msg)
        && (msg.metadata?.observedMessageIds ?? []).some((id) => this.spokenIds.includes(id)));
    }

    await recordRelationshipEvidence(this.graphStore, [...answeredBy].flatMap(([to, answered]) =>
      (answered ? ["heard", "answered"] as const : ["heard"] as const)
        .map((kind) => ({ from: this.id, to, kind, tick: ctx.tickCount }))));
  }

  private isAddressedToMe(msg: Message): boolean {
    let target: unknown;
    try {
      target = (JSON.parse(msg.content) as { target?: unknown } | null)?.target;
    } catch {
      return false;
    }
    if (typeof target !== "string") return false;
    const name = target.trim().toLowerCase();
    return [this.id, this.config.name, this.config.profile?.name].some((own) => own?.toLowerCase() === name);
  }

  private perceives(): boolean {
    return this.perceptionEngine != null && this.stimulusBus != null && this.attentionPolicy != null;
  }

  /**
   * In perception mode the router mirrors each speech stimulus into a message. The PERCEZIONI section
   * already lists what the agent heard.
   */
  private isAlsoPercept(message: Message): boolean {
    return this.perceives() && message.metadata?.stimulusId != null && splitMessagesByChannel([message]).voice.length > 0;
  }

  /**
   * Asks the model, or the policy, for one turn. Returns no action when the response is not
   * valid, two when the agent used tools and then spoke or acted, and nothing at all when the
   * policy has nothing to do.
   */
  private async singleIteration(
    ctx: WorldContext,
    rules: RulesContext,
    incomingMessages: Message[],
    iterationIndex: number,
    tickContext: TickContext,
    rankedPercepts: RankedPercept[],
  ): Promise<Turn | undefined> {
    const { policy } = this;
    if (!policy) {
      const messages = this.buildTurnMessages(ctx, rules, incomingMessages, iterationIndex, tickContext, rankedPercepts);
      const llm = this.promotedUntil === undefined ? this.llm : this.promotedLlm ?? this.llm;
      return this.takeTurn(ctx, llm, messages, 3, this.responseRepairAttempts, incomingMessages, iterationIndex, rankedPercepts);
    }
    const decision = policy(this.viewTurn(ctx.tickCount, incomingMessages, rankedPercepts, tickContext.relationships));
    this.toolResults = [];
    if (!decision) return undefined;
    const answer = new DecidedAnswer(decision);
    const turn = await this.takeTurn(ctx, answer, [], answer.rounds, 0, incomingMessages, iterationIndex, rankedPercepts);
    return decision.stateUpdate && !decision.actionType ? { ...turn, stateDelta: decision.stateUpdate } : turn;
  }

  private buildTurnMessages(
    ctx: WorldContext,
    rules: RulesContext,
    incomingMessages: Message[],
    iterationIndex: number,
    tickContext: TickContext,
    rankedPercepts: RankedPercept[],
  ): AgentMessage[] {
    const perceptionActive = this.perceives();

    const dominantTopic = perceptionActive
      ? this.findDominantTopic(rankedPercepts, ctx.tickCount)
      : undefined;

    const systemPrompt = this.buildSystemPromptWithPerception(
      rules,
      tickContext,
      rankedPercepts,
      dominantTopic,
    );

    const buckets = splitMessagesByChannel(incomingMessages);

    const messages: AgentMessage[] = [
      { role: "system", content: systemPrompt },
    ];

    if (buckets.call.length > 0) {
      const lines = buckets.call.map((m) => formatCallLine(m)).join("\n");
      messages.push({
        role: "user",
        content: `Chiamata in corso — trascrizione in diretta:\n${lines}\n\nUsa 'speak_in_call' per parlare al telefono o 'hang_up' per riattaccare.`,
      });
    }

    if (buckets.sms.length > 0) {
      const lines = buckets.sms.map((m) => formatSmsLine(m)).join("\n");
      messages.push({
        role: "user",
        content: `SMS in arrivo:\n${lines}\n\nPuoi rispondere con 'send_sms' al numero del mittente, oppure ignorare.`,
      });
    }

    if (buckets.direct.length > 0) {
      const lines = buckets.direct.map((m) => `[${m.from}]: ${m.content}`).join("\n");
      messages.push({
        role: "user",
        content: `Messaggi privati per te (gli altri non li vedono):\n${lines}`,
      });
    }

    if (buckets.announcement.length > 0) {
      const lines = buckets.announcement.map((m) => `[${m.from}]: ${m.content}`).join("\n");
      messages.push({
        role: "user",
        content: `Annuncio per tutti:\n${lines}`,
      });
    }

    const voice = buckets.voice.filter((m) => !this.isAlsoPercept(m));
    if (voice.length > 0) {
      const observedContent = voice
        .map((m) => `[${m.from}]: ${m.content}`)
        .join("\n");
      messages.push({
        role: "user",
        content: `Le seguenti persone hanno parlato o agito nella tua zona:\n${observedContent}\n\nDevi reagire a questi messaggi. Puoi essere d'accordo, in disaccordo, ignorare chi non ti interessa, o rispondere come ritieni opportuno per il tuo personaggio.`,
      });
    }

    if (this.rejections.length > 0) {
      messages.push({
        role: "user",
        content: `Queste tue azioni sono state respinte e non hanno avuto effetto: nessuno le ha viste.\n${
          this.rejections.map((rejection) => rejection.text).join("\n")
        }\nTienine conto.`,
      });
    }

    // Build tool section with specific tool names
    let toolSection = "";
    if (this.externalTools.length > 0) {
      const toolList = this.externalTools.slice(0, 15).map(t => `  - ${t.name}: ${t.description}`).join("\n");
      toolSection = `\nI TUOI STRUMENTI (usali attivamente, non limitarti a parlare!):\n${toolList}\nPer usarli, il sistema li chiamera automaticamente se li menzioni nel contesto.`;
    }

    // Energy-based warning (aligned with fatigue need when tracked)
    let energy = this.internalState.energy;
    let energyWarning = "";
    const fatigueNeed = this.needsTracker?.get(this.id)?.needs.find((n) => n.id === "fatigue");
    const fatigueActive = fatigueNeed != null
      && fatigueNeed.value >= (fatigueNeed.activationThreshold ?? 0.5);
    if (fatigueActive) {
      const fatiguePct = Math.round(fatigueNeed!.value * 100);
      if (fatigueNeed!.value >= (fatigueNeed!.criticalThreshold ?? 0.9)) {
        energyWarning = `\n⚠️ Stanchezza CRITICA (${fatiguePct}%). DEVI riposare: usa "finish", "observe" o interact con riposo/sleep.`;
      } else {
        energyWarning = `\n⚠️ Sei stanco (${fatiguePct}%). Considera riposo invece di azioni faticose.`;
      }
      if (energy > 50) {
        energy = Math.max(20, 100 - Math.round(fatigueNeed!.value * 80));
      }
    } else if (energy < 20) {
      energyWarning = `\n⚠️ Energia CRITICA (${energy}/100). DEVI riposare: usa "finish" o "observe".`;
    } else if (energy < 40) {
      energyWarning = `\n⚠️ Energia bassa (${energy}/100). Considera "observe" o "finish" invece di azioni faticose.`;
    }

    const actionTypeUnion = perceptionActive
      ? `"speak" | "observe" | "interact" | "perceive" | "finish"`
      : `"speak" | "observe" | "interact" | "finish"`;

    const perceiveLine = perceptionActive
      ? `\n- "perceive": Se hai notato qualcosa ma non meriti reagire (rumore di sfondo, persone lontane). Resti in silenzio attivo.`
      : "";

    const silentRule = perceptionActive
      ? `\n6. Se nessun percetto merita una reazione, scegli "perceive" o "observe" invece di parlare a vuoto.`
      : "";

    const languages = this.perceptionEngine?.getLanguages(this.id) ?? [];
    const metadataSchema = perceptionActive
      ? `,
  "metadata": {
    "topicId": "id del filo se stai rispondendo a un percetto",
    "inResponseTo": "id dello stimolo a cui rispondi",
    "intensity": numero 0-1 opzionale per quanto forte/parlato e udibile sei${languages.length > 0 ? `,
    "language": "lingua in cui parli, tra: ${languages.join(", ")}"` : ""}
  }`
      : "";

    messages.push({
      role: "user",
      content: `Tick ${ctx.tickCount}, iterazione ${iterationIndex + 1}/${this.iterationsPerTick}. Energia: ${energy}/100.${energyWarning}${toolSection}

QUANDO USARE OGNI AZIONE:
- "speak": SOLO quando hai qualcosa di SPECIFICO da dire. NON usarlo come default.
- "observe": Quando vuoi capire cosa succede intorno a te. Usa PRIMA di parlare se la situazione non e chiara.
- "interact": Per azioni fisiche: lavorare nei campi, cucinare, spostarti, dare/prendere oggetti, abbracciare.
- "finish": Se sei stanco, se non hai nulla da aggiungere, o se vuoi riposare.${perceiveLine}

REGOLA VARIETA: Non fare SEMPRE "speak". Le persone reali osservano, agiscono fisicamente, riposano.
Se hai strumenti disponibili, USALI. Non descrivere a parole quello che potresti fare con un tool.

REGOLE DI RISPOSTA:
1. Rispondi SOLO con un oggetto JSON valido.
2. Il campo "stateUpdate" e OBBLIGATORIO. DEVI aggiornare il tuo stato.
3. "content" in prima persona, come parleresti/faresti davvero.
4. Se hai ricevuto messaggi, REAGISCI. Non ignorarli.
5. NON ripetere cose gia dette nei tick precedenti.${silentRule}

{
  "actionType": ${actionTypeUnion},
  "content": "quello che dici/fai/osservi",
  "target": "nome agente a cui ti rivolgi (opzionale)",
  "stateUpdate": {
    "mood": "umore attuale (OBBLIGATORIO)",
    "energy": numero 0-100 (OBBLIGATORIO, diminuisce con attivita),
    "goals": ["obiettivi aggiornati"]
  }${metadataSchema}
}`,
    });
    return messages;
  }

  private async takeTurn(
    ctx: WorldContext,
    llm: LLMAdapter,
    messages: AgentMessage[],
    maxIterations: number,
    repairAttempts: number,
    incomingMessages: Message[],
    iterationIndex: number,
    rankedPercepts: RankedPercept[],
  ): Promise<Turn> {
    const agentCtx: WorldContext = {
      ...ctx,
      metadata: { ...ctx.metadata, currentAgentId: this.id },
    };

    const perceivedIds = rankedPercepts.map((r) => r.percept.stimulus.id);
    const warnings: NonNullable<AgentAction["governance"]>[] = [];
    const result = await runAgentTurn({
      messages,
      llm,
      tools: this.externalTools,
      maxIterations,
      worldContext: agentCtx,
      runTool: this.toolRunner && ((tool, input, toolCtx) => this.toolRunner!.run(tool, input, toolCtx)),
      reviewToolCalls: this.actionGate && this.reviewToolCalls(
        this.actionGate,
        this.proposalBase(ctx.tickCount, iterationIndex, incomingMessages, perceivedIds),
        warnings,
      ),
      exclusive: this.exclusive,
    });

    const toolResults = result.toolResults;
    this.toolResults = toolResults;
    for (const reason of result.invalidToolCalls) {
      this.logDiagnostic?.("action:invalid", { reason, response: "", repairAttempts: 0 });
    }

    // The last message is not an answer when the tool loop reached its limit.
    const lastMsg = result.messages.at(-1);
    const parsed = lastMsg?.role === "assistant"
      ? await this.parseResponse(llm, result.messages, lastMsg.content, repairAttempts)
      : undefined;
    if (!parsed && toolResults.length === 0) return { actions: [], perceivedIds };

    const stateDelta = parsed?.stateUpdate ?? {
      energy: applyEnergyDecay(this.internalState.energy, parsed?.actionType ?? "tool_call"),
    };

    const metadata = this.buildActionMetadata(parsed?.metadata, rankedPercepts);
    const base = {
      agentId: this.id,
      tick: ctx.tickCount,
      ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    };
    const answer: AgentAction | undefined = parsed
      && { ...base, actionType: parsed.actionType, payload: parsed.payload };
    if (toolResults.length === 0) return { actions: answer ? [answer] : [], stateDelta, perceivedIds };

    // Tool results stay with the caller. What it then says or does is an action of its own. With a
    // gate every answer is, because it is judged after the tools have run.
    const ownAction = answer?.actionType === "speak" || answer?.actionType === "interact" || this.actionGate
      ? answer
      : undefined;
    const toolAction: AgentAction = {
      ...base,
      actionType: "tool_call",
      payload: { toolResults, summary: ownAction ? "" : parsed?.payload ?? "" },
      ...(warnings[0] ? { governance: warnings[0] } : {}),
    };
    return { actions: ownAction ? [toolAction, ownAction] : [toolAction], stateDelta, perceivedIds };
  }

  /**
   * Parses the model's answer. When it is not a valid action it asks again, up
   * to `maxRepairs` times. Returns undefined if no answer is valid.
   */
  private async parseResponse(
    llm: LLMAdapter,
    conversation: AgentMessage[],
    response: string,
    maxRepairs: number,
  ): Promise<ParsedAction | undefined> {
    const first = parseAgentAction(response);
    if (first.valid) return first;

    let reason = first.reason;
    const messages = [...conversation];
    let repairAttempts = 0;
    while (repairAttempts < maxRepairs) {
      repairAttempts++;
      messages.push({
        role: "user",
        content: `La tua risposta non e valida: ${reason}. Rispondi di nuovo SOLO con l'oggetto JSON richiesto.`,
      });
      let retry: LLMResponse;
      try {
        retry = await llm.chat(messages);
      } catch (error) {
        if (!(error instanceof TokenBudgetExceededError)) throw error;
        reason = `${reason}. ${error.message}`;
        repairAttempts--;
        break;
      }
      const parsed = parseAgentAction(retry.content);
      if (parsed.valid) {
        this.logDiagnostic?.("action:repaired", {
          reason: first.reason,
          response: excerpt(response),
          repairAttempts,
        });
        return parsed;
      }
      reason = parsed.reason;
      messages.push({ role: "assistant", content: retry.content });
    }

    this.logDiagnostic?.("action:invalid", { reason, response: excerpt(response), repairAttempts });
    return undefined;
  }

  /**
   * Runs the perception pipeline (PerceptionEngine + AttentionPolicy) for
   * the current tick and returns the percepts the agent actually attends
   * to. Updates the rolling novelty window so percepts seen this tick are
   * marked as "non-novel" on the next call.
   */
  private async computeAttendedPercepts(
    tick: number,
    relationships: Relationship[],
  ): Promise<RankedPercept[]> {
    if (!this.perceptionEngine || !this.stimulusBus || !this.attentionPolicy) {
      return [];
    }

    let raw = this.perceiveRetained(tick);
    const reached = idsOf(raw);
    this.ignored = { attention: [], plugin: [] };
    const worldCtx = this.getWorldContext?.();
    const { perceptionEngine, pluginRegistry } = this;
    if (pluginRegistry && worldCtx) {
      const delivered = await Promise.all(raw.map((percept) =>
        perceptionEngine.deliverOnce(this.id, percept, (percepts) =>
          pluginRegistry.runPerceptDeliveredHooks(this.id, percepts, worldCtx))));
      raw = await pluginRegistry.runPerceptsGatheredHooks(this.id, delivered.flat(), worldCtx);
    }
    const left = idsOf(raw);
    this.ignored.plugin = reached.filter((id) => !left.includes(id));
    if (raw.length === 0) return [];
    this.rememberTopicParticipants(raw);

    const ranked = this.attentionPolicy.process(raw, {
      agentId: this.id,
      agentState: this.internalState,
      ...(this.needsTracker?.get(this.id)
        ? { needs: this.needsTracker.get(this.id)! }
        : {}),
      relationships,
      recentPerceptStimulusIds: this.recentPerceivedStimulusIds,
      currentTick: tick,
      ...(this.config.attention ? { config: this.config.attention } : {}),
    });

    this.heardPercepts.push(...ranked.map((r) => r.percept).filter(({ stimulus, intelligibility }) =>
      stimulus.kind === "speech" && stimulus.source.kind === "agent" && intelligibility !== 0
      // A stimulus stays perceivable for some ticks, but it was said once.
      && !this.recentPerceivedStimulusIds.includes(stimulus.id)));

    const seen = ranked.map((r) => r.percept.stimulus.id);
    this.ignored.attention = left.filter((id) => !seen.includes(id));
    if (seen.length > 0) {
      this.recentPerceivedStimulusIds = [
        ...this.recentPerceivedStimulusIds,
        ...seen,
      ].slice(-50);
    }

    return ranked;
  }

  /** An agent knows who takes part in a topic only from what it heard and understood. */
  private rememberTopicParticipants(percepts: Percept[]): void {
    for (const topicId of this.topicParticipants.keys()) {
      if (!this.topicTracker?.getTopic(topicId)) this.topicParticipants.delete(topicId);
    }
    for (const { stimulus } of percepts.map(withoutUnintelligibleContent)) {
      if (!stimulus.topicId || !this.topicTracker?.getTopic(stimulus.topicId)) continue;
      const known = this.topicParticipants.get(stimulus.topicId) ?? new Set();
      this.topicParticipants.set(stimulus.topicId, known.add(stimulus.source.id));
    }
  }

  private perceiveRetained(tick: number): Percept[] {
    if (!this.perceptionEngine || !this.stimulusBus) return [];
    const retainedTicks = this.stimulusBus
      .getRetainedTicks()
      .filter((retainedTick) => retainedTick <= tick);
    const out: Percept[] = [];
    for (const retainedTick of retainedTicks) {
      out.push(...this.perceptionEngine.perceiveFor(
        this.id,
        this.stimulusBus,
        retainedTick,
      ));
    }
    return out.filter(({ stimulus }) => this.stimulusBus!.isNoticeable(stimulus, tick));
  }

  /**
   * Picks the open topic the agent is most engaged with. Heuristic: the
   * topic that appears most often in the agent's current attended percepts
   * (and that the agent itself is a participant of, when possible).
   */
  private findDominantTopic(
    rankedPercepts: RankedPercept[],
    tick: number,
  ): Topic | undefined {
    if (!this.topicTracker || rankedPercepts.length === 0) return undefined;
    const counts = new Map<string, number>();
    for (const r of rankedPercepts) {
      const tid = r.percept.stimulus.topicId;
      if (!tid) continue;
      counts.set(tid, (counts.get(tid) ?? 0) + 1);
    }
    if (counts.size === 0) {
      // Fall back to the most recent open topic the agent has spoken in.
      return this.topicTracker.openTopicsForAgent(this.id, tick);
    }
    let bestId: string | undefined;
    let bestCount = 0;
    for (const [tid, count] of counts) {
      if (count > bestCount) {
        bestId = tid;
        bestCount = count;
      }
    }
    if (!bestId) return undefined;
    return this.topicTracker.getTopic(bestId);
  }

  /**
   * Wraps `BaseAgent.buildSystemPrompt` and appends perception-related
   * sections (PERCEZIONI, FILO DISCORSIVO, BISOGNI ATTIVI) when the
   * realistic-simulation layer is wired in. In legacy mode this is a
   * no-op pass-through and the prompt is bit-for-bit identical to before.
   */
  private buildSystemPromptWithPerception(
    rules: RulesContext,
    tickContext: TickContext,
    rankedPercepts: RankedPercept[],
    dominantTopic: Topic | undefined,
  ): string {
    const base = this.buildSystemPrompt(rules, tickContext);
    const extra: string[] = [];

    if (rankedPercepts.length > 0) {
      const topicById = this.topicTracker
        ? new Map<string, Topic>()
        : undefined;
      if (this.topicTracker && topicById) {
        for (const r of rankedPercepts) {
          const tid = r.percept.stimulus.topicId;
          if (!tid || topicById.has(tid)) continue;
          const topic = this.topicTracker.getTopic(tid);
          if (topic) topicById.set(tid, topic);
        }
      }
      const perceptsSection = buildPerceptsPrompt(rankedPercepts, topicById);
      if (perceptsSection) extra.push(perceptsSection);
    }

    if (dominantTopic) {
      extra.push(buildTopicContextPrompt(
        dominantTopic,
        [...this.topicParticipants.get(dominantTopic.id) ?? []],
      ));
    }

    if (this.affordanceResolver && rankedPercepts.length > 0) {
      const affordances = this.affordanceResolver.fromPercepts(
        rankedPercepts.map((r) => r.percept),
      );
      const affordancesSection = buildAffordancesPrompt(affordances);
      if (affordancesSection) extra.push(affordancesSection);
    }

    if (this.needsTracker) {
      const needs = this.needsTracker.get(this.id);
      const needsSection = buildNeedsPrompt(needs);
      if (needsSection) extra.push(needsSection);

      const dynamicGoals = this.needsTracker.dynamicGoals(this.id);
      const goalsSection = buildDynamicGoalsPrompt(dynamicGoals);
      if (goalsSection) extra.push(goalsSection);
    }

    if (extra.length === 0) return base;
    return `${base}\n\n${extra.join("\n\n")}`;
  }

  private buildActionMetadata(
    parsedMetadata: TimelineMetadata | undefined,
    rankedPercepts: RankedPercept[],
  ): TimelineMetadata {
    const metadata: TimelineMetadata = { ...(parsedMetadata ?? {}) };
    const topStimulus = rankedPercepts[0]?.percept.stimulus;
    if (topStimulus) {
      if (metadata.topicId == null && topStimulus.topicId) {
        metadata.topicId = topStimulus.topicId;
      }
      if (metadata.inResponseTo == null) {
        metadata.inResponseTo = topStimulus.id;
        metadata.inResponseToInferred = true;
      }
    }
    return metadata;
  }
}

/** What one model turn leads to, before it takes effect. */
interface Turn {
  actions: AgentAction[];
  stateDelta?: Partial<AgentInternalState> | undefined;
  perceivedIds: string[];
}

const EXCERPT_LENGTH = 500;

function excerpt(text: string): string {
  return text.length > EXCERPT_LENGTH ? `${text.slice(0, EXCERPT_LENGTH)}…` : text;
}

interface MessageBuckets {
  sms: Message[];
  call: Message[];
  direct: Message[];
  announcement: Message[];
  voice: Message[];
}

/**
 * Splits a list of incoming messages into buckets so the prompt can
 * present each channel separately.
 *
 * - `call`: messages from the current phone call (type === "call_transcript")
 * - `sms`: text messages (type === "sms")
 * - `direct`: other private messages
 * - `voice`: everything else (speak/observe/warn/system)
 */
function splitMessagesByChannel(messages: Message[]): MessageBuckets {
  const buckets: MessageBuckets = { sms: [], call: [], direct: [], announcement: [], voice: [] };
  for (const msg of messages) {
    if (msg.type === "call_transcript") buckets.call.push(msg);
    else if (msg.type === "sms") buckets.sms.push(msg);
    else if (isPrivateMessage(msg)) buckets.direct.push(msg);
    else if (msg.type === "system") buckets.announcement.push(msg);
    else buckets.voice.push(msg);
  }
  return buckets;
}

function formatSmsLine(msg: Message): string {
  const number = msg.metadata?.fromNumber;
  const label = number ? `${number} (${msg.from})` : msg.from;
  return `[${label}]: ${msg.content}`;
}

function formatCallLine(msg: Message): string {
  const isSystem = msg.metadata?.system === true;
  if (isSystem) return msg.content;
  const number = msg.metadata?.fromNumber;
  const label = number ? `${number} (${msg.from})` : msg.from;
  return `[${label}]: ${msg.content}`;
}

function idsOf(percepts: Percept[]): string[] {
  return percepts.map(({ stimulus }) => stimulus.id);
}
