import { createMessageId } from "../../messaging/MessageBus.js";
import type { MessageBus } from "../../messaging/MessageBus.js";
import type {
  Message,
  MessageDeliveryReceipt,
  MessageMetadata,
  MessageRouteKind,
} from "../../messaging/Message.js";
import type { AgentAction } from "../../types/AgentTypes.js";
import type { GraphStore } from "../../types/GraphTypes.js";
import type { NeighborhoodManager } from "../../graph/NeighborhoodManager.js";
import type { ConversationManager } from "../../messaging/ConversationManager.js";
import type { LocationIndex } from "../../location/LocationIndex.js";
import type { StimulusBus } from "../../perception/StimulusBus.js";
import { createStimulusId } from "../../perception/StimulusBus.js";
import { withoutUnintelligibleContent } from "../../perception/intelligibility.js";
import type { PerceptionEngine } from "../../perception/PerceptionEngine.js";
import type { Stimulus } from "../../types/StimulusTypes.js";
import type { TopicTracker } from "../../perception/TopicTracker.js";
import type { PluginRegistry } from "../../plugins/PluginRegistry.js";
import type {
  UnroutableMessagePolicy,
  WorldContext,
} from "../../types/WorldTypes.js";

export interface MessageRouterDeps {
  conversationManager?: ConversationManager | undefined;
  neighborhoodManager?: NeighborhoodManager | undefined;
  graphStore?: GraphStore | undefined;
  locationIndex?: LocationIndex | undefined;
  defaultBroadcastRadius?: number | undefined;
  stimulusBus?: StimulusBus | undefined;
  perceptionEngine?: PerceptionEngine | undefined;
  topicTracker?: TopicTracker | undefined;
  pluginRegistry?: Pick<
    PluginRegistry,
    | "runStimulusEmitHooks"
    | "runPerceptDeliveredHooks"
    | "runMessageRoutedHooks"
  > | undefined;
  getWorldContext?: (() => WorldContext) | undefined;
  /**
   * When the perception layer is active and no perceiver picked the speech
   * up, fall back to the legacy cascade. When false (the strict realistic
   * default) the speech simply doesn't reach anyone.
   */
  perceptionFallbackToLegacy?: boolean | undefined;
  /** Legacy routing behavior when no audience can be resolved. */
  unroutableMessagePolicy?: UnroutableMessagePolicy | undefined;
}

type PerceptionPublishResult =
  | { status: "reached"; receipt: MessageDeliveryReceipt }
  | { status: "unreached"; reason: string }
  | { status: "cancelled"; reason: string };

/**
 * Decides who can notice an agent's action, and publishes it to them.
 *
 * Only two kinds of action are observable (ADR 011): `speak` is heard, and
 * `interact` is seen by agents with a `sight` sense. The others are private,
 * tool calls and their results included.
 *
 * Two modes coexist:
 *
 *   - **Perception** mode (when both `stimulusBus` and `perceptionEngine`
 *     are wired): the speech is converted into a `Stimulus` published on
 *     the stimulus bus, and the corresponding chat-room style messages are
 *     emitted only to the agents whose senses actually picked it up.
 *
 *   - **Legacy** cascade (default): conversation participants
 *     → neighborhood peers (if configured + graph store available)
 *     → agents within proximity radius (if locationIndex + radius set)
 *     → global broadcast (fallback). There is no sight in this mode, so
 *     physical acts are not visible to others.
 *
 * The legacy behavior is preserved when no perception layer is supplied so
 * existing scenarios keep working unchanged.
 */
export class MessageRouter {
  constructor(
    private readonly bus: MessageBus,
    private readonly deps: MessageRouterDeps,
  ) {}

  /**
   * Makes the action observable, when it is. Returns the delivery receipt of
   * a `speak` action, and undefined for every other type.
   */
  async dispatch(
    agentId: string,
    action: AgentAction,
    tick: number,
    hasNeighborhoodConfig: boolean,
  ): Promise<MessageDeliveryReceipt | undefined> {
    if (action.actionType === "speak") {
      return this.publish(agentId, action, tick, hasNeighborhoodConfig);
    }
    if (action.actionType === "interact" && this.deps.stimulusBus && this.deps.perceptionEngine) {
      const stim = await this.runEmitHooks({
        ...createActionStimulus(agentId, action, tick),
        kind: "action",
        channel: "sight",
      });
      if (stim) this.deps.stimulusBus.publish(stim);
    }
    return undefined;
  }

  /** Delivers speech. Use {@link dispatch} for an action of any type. */
  async publish(
    agentId: string,
    action: AgentAction,
    tick: number,
    hasNeighborhoodConfig: boolean,
  ): Promise<MessageDeliveryReceipt> {
    const actionMetadata = action.metadata;
    const msg: Omit<Message, "to"> = {
      id: createMessageId(),
      from: agentId,
      type: "speak" as const,
      content: JSON.stringify(action.payload),
      tick,
      ...(actionMetadata ? { metadata: { ...actionMetadata } } : {}),
    };

    // Phase 1: perception path takes precedence when wired.
    if (this.deps.stimulusBus && this.deps.perceptionEngine) {
      const result = await this.publishViaPerception(agentId, action, msg, tick);
      if (result.status === "reached") return result.receipt;
      if (result.status === "cancelled") {
        return this.recordDropped(msg, result.reason);
      }
      if (!this.deps.perceptionFallbackToLegacy) {
        // Strict realistic mode: speech evaporates if no one perceives it.
        console.warn(
          `[MessageRouter] Perception dropped speech from "${agentId}" at tick ${tick}: ${result.reason}.`,
        );
        return this.recordDropped(msg, result.reason);
      }
      // else fall through to legacy cascade.
    }

    if (this.deps.conversationManager) {
      const conv = this.deps.conversationManager.getConversationForAgent(agentId);
      if (conv) {
        const recipients = conv.participantIds.filter((id) => id !== agentId);
        return this.deliverToGroup(msg, recipients, "conversation", {
          conversationId: conv.id,
          threadId: `conversation:${conv.id}`,
          audienceKey: audienceKey(conv.participantIds),
        });
      }
    }

    if (
      this.deps.neighborhoodManager
      && this.deps.graphStore
      && hasNeighborhoodConfig
    ) {
      const neighbors = (await this.deps.neighborhoodManager.getActiveNeighbors(
        agentId,
        this.deps.graphStore,
      )).filter((id) => this.bus.canReceive(id));
      if (neighbors.length > 0) {
        return this.deliverToGroup(msg, neighbors, "neighborhood", {
          threadId: `neighborhood:${audienceKey([agentId, ...neighbors])}`,
          audienceKey: audienceKey([agentId, ...neighbors]),
        });
      }
    }

    if (
      this.deps.locationIndex
      && this.deps.defaultBroadcastRadius
      && this.deps.defaultBroadcastRadius > 0
    ) {
      const nearby = this.deps.locationIndex.findNearby(
        agentId,
        this.deps.defaultBroadcastRadius,
      );
      if (nearby.length > 0) {
        const recipients = nearby.map((n) => n.agentId);
        return this.deliverToGroup(msg, recipients, "proximity", {
          threadId: `proximity:${audienceKey([agentId, ...recipients])}`,
          audienceKey: audienceKey([agentId, ...recipients]),
        });
      }
    }

    const policy = this.deps.unroutableMessagePolicy ?? "broadcast";
    if (policy === "drop") {
      console.warn(
        `[MessageRouter] Dropped unroutable speech from "${agentId}" at tick ${tick}.`,
      );
      return this.recordDropped(msg, "no_routing_audience");
    }
    if (policy === "error") {
      const receipt = await this.recordDropped(msg, "no_routing_audience");
      throw new Error(
        `[MessageRouter] No routing audience for agent "${agentId}" at tick ${tick} ` +
          `(message ${receipt.messageId}).`,
      );
    }

    console.warn(
      `[MessageRouter] Agent "${agentId}" falling back to broadcast at tick ${tick}. ` +
        `Consider configuring neighborhood, location, or broadcastRadius.`,
    );
    return this.deliverBroadcast(msg);
  }

  private async deliverToGroup(
    msg: Omit<Message, "to">,
    recipientIds: string[],
    route: Exclude<MessageRouteKind, "broadcast" | "dropped">,
    routeMetadata: Partial<MessageMetadata> = {},
    projections?: ReadonlyMap<string, string>,
  ): Promise<MessageDeliveryReceipt> {
    const recipients = [...new Set(recipientIds)];
    const routedMessage: Omit<Message, "to"> = {
      ...msg,
      metadata: {
        ...(msg.metadata ?? {}),
        ...routeMetadata,
      },
    };
    this.bus.publishToGroup(routedMessage, recipients, projections);
    return this.emitReceipt({
      messageId: msg.id,
      from: msg.from,
      recipients,
      route,
      tick: msg.tick,
      metadata: routedMessage.metadata,
    });
  }

  private async deliverBroadcast(
    msg: Omit<Message, "to">,
  ): Promise<MessageDeliveryReceipt> {
    const routedMessage: Message = {
      ...msg,
      to: "*",
      metadata: {
        ...(msg.metadata ?? {}),
        threadId: "broadcast:*",
        audienceKey: "*",
      },
    };
    this.bus.publish(routedMessage);
    return this.emitReceipt({
      messageId: msg.id,
      from: msg.from,
      recipients: "*",
      route: "broadcast",
      tick: msg.tick,
      metadata: routedMessage.metadata,
    });
  }

  private async recordDropped(
    msg: Omit<Message, "to">,
    reason: string,
  ): Promise<MessageDeliveryReceipt> {
    return this.emitReceipt({
      messageId: msg.id,
      from: msg.from,
      recipients: [],
      route: "dropped",
      tick: msg.tick,
      ...(msg.metadata ? { metadata: msg.metadata } : {}),
      reason,
    });
  }

  private async emitReceipt(
    receipt: MessageDeliveryReceipt,
  ): Promise<MessageDeliveryReceipt> {
    const worldCtx = this.deps.getWorldContext?.();
    if (this.deps.pluginRegistry && worldCtx) {
      await this.deps.pluginRegistry.runMessageRoutedHooks(receipt, worldCtx);
    }
    return receipt;
  }

  private async runEmitHooks(stim: Stimulus): Promise<Stimulus | null> {
    const worldCtx = this.deps.getWorldContext?.();
    if (!this.deps.pluginRegistry || !worldCtx) return stim;
    return this.deps.pluginRegistry.runStimulusEmitHooks(stim, worldCtx);
  }

  /**
   * Emits the speech as a stimulus on the StimulusBus, then mirrors it as
   * directed messages to whoever's senses picked the stimulus up. Returns
   * true when at least one perceiver was reached (so the caller knows to
   * skip the legacy cascade).
   */
  private async publishViaPerception(
    agentId: string,
    action: AgentAction,
    msg: Omit<Message, "to">,
    tick: number,
  ): Promise<PerceptionPublishResult> {
    const bus = this.deps.stimulusBus!;
    const engine = this.deps.perceptionEngine!;

    const base = createActionStimulus(agentId, action, tick);
    const language = action.metadata?.language ?? engine.getLanguages(agentId)[0];
    const stim = await this.runEmitHooks({
      ...base,
      kind: "speech",
      channel: "sound",
      metadata: { ...base.metadata, messageId: msg.id, ...(language ? { language } : {}) },
    });
    if (!stim) return { status: "cancelled", reason: "stimulus_cancelled" };

    const topicId = this.deps.topicTracker?.ingest(stim);
    if (topicId) stim.topicId = topicId;

    bus.publish(stim);

    const { pluginRegistry } = this.deps;
    const worldCtx = this.deps.getWorldContext?.();
    const recipients: string[] = [];
    const projections = new Map<string, string>();
    for (const [perceiverId, percept] of engine.perceiveStimulus(stim)) {
      const delivered = pluginRegistry && worldCtx
        ? await engine.deliverOnce(perceiverId, percept, (percepts) =>
            pluginRegistry.runPerceptDeliveredHooks(perceiverId, percepts, worldCtx))
        : [percept];
      const admitted = delivered.find((p) => p.stimulus.id === stim.id);
      if (!admitted) continue;
      recipients.push(perceiverId);
      const { payload } = withoutUnintelligibleContent(admitted).stimulus;
      if (payload !== stim.payload) projections.set(perceiverId, JSON.stringify(payload));
    }

    if (recipients.length === 0) {
      return {
        status: "unreached",
        reason: engine.explainUndelivered(stim, agentId),
      };
    }

    const receipt = await this.deliverToGroup(
      { ...msg, content: JSON.stringify(stim.payload) },
      recipients,
      "perception",
      {
        stimulusId: stim.id,
        ...(stim.topicId ? { topicId: stim.topicId } : {}),
        ...(stim.causedByStimulusId
          ? { inResponseTo: stim.causedByStimulusId }
          : {}),
        threadId: stim.topicId
          ? `perception:${stim.topicId}`
          : `perception:${stim.id}`,
        audienceKey: audienceKey([agentId, ...recipients]),
      },
      projections,
    );
    return { status: "reached", receipt };
  }
}

function createActionStimulus(
  agentId: string,
  action: AgentAction,
  tick: number,
): Omit<Stimulus, "kind" | "channel"> {
  const { topicId, inResponseTo } = action.metadata ?? {};
  return {
    id: createStimulusId(),
    source: { kind: "agent", id: agentId },
    tick,
    intensity: extractIntensity(action),
    payload: action.payload,
    ...(topicId != null ? { topicId: String(topicId) } : {}),
    ...(inResponseTo != null ? { causedByStimulusId: String(inResponseTo) } : {}),
    metadata: { ...action.metadata },
  };
}

function extractIntensity(action: AgentAction): number {
  const meta = action.metadata as Record<string, unknown> | undefined;
  const explicit = meta?.["intensity"];
  if (typeof explicit === "number") {
    return Math.max(0, Math.min(1, explicit));
  }
  return 0.7;
}

function audienceKey(agentIds: string[]): string {
  return [...new Set(agentIds)].sort().join("|");
}
