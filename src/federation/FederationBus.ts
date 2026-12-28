import { randomUUID } from "node:crypto";
import { z } from "zod";

import type { MessageBus } from "../messaging/MessageBus.js";
import { createMessageId } from "../messaging/MessageBus.js";
import type { Message, MessageType } from "../messaging/Message.js";
import type { PluginRegistry } from "../plugins/PluginRegistry.js";

import type { FederationTransport } from "./FederationTransport.js";
import { ResumeMeeting, answerWithoutBoundary } from "./ResumeMeeting.js";
import type {
  CrossWorldChannel,
  CrossWorldEnvelope,
  FederationBoundary,
  Unsubscribe,
  WorldNode,
} from "./types.js";
import { format, parse } from "./FederatedAgentId.js";
import { FederationInboundQueue } from "./FederationInboundQueue.js";
import { crossWorldEnvelopeSchema, worldNodeSchema } from "./schemas.js";
import type { RunReplay } from "../journal/RunReplay.js";

const DEFAULT_MAX_INBOUND_QUEUE = 1000;
/** Envelope ids remembered to recognise duplicates. */
const SEEN_LIMIT = 10_000;

export interface FederationBusOptions {
  worldNode: WorldNode;
  transport: FederationTransport;
  messageBus: MessageBus;
  pluginRegistry: PluginRegistry;
  /** Reads the current local tick. The bus uses it to time outbound envelopes. */
  getCurrentTick: () => number;
  /** Returns true when an agent with that bare id exists locally. */
  hasLocalAgent: (agentId: string) => boolean;
  /** Worlds whose envelopes are accepted. Without it nothing gets in. */
  peers?: readonly string[] | undefined;
  /** Envelopes kept while waiting for the next tick. Default: 1000. */
  maxInboundQueue?: number | undefined;
  /** The ID of an envelope. It has to be the same if the message is sent again after an interruption. */
  createId?: ((message: Message) => string) | undefined;
  now?: (() => Date) | undefined;
  /** Called for each envelope that will be sent, during the tick of its message. */
  onDeparture?: ((envelope: CrossWorldEnvelope, message: Message) => void) | undefined;
  /** The world goes on together with others from here. */
  boundary?: FederationBoundary | undefined;
  /** Called for each envelope let in, before it is delivered. */
  onArrival?: ((envelope: CrossWorldEnvelope) => void) | undefined;
  /** False for a world that must reach nothing outside. Default: true. */
  sends?: boolean | undefined;
  /** While the world repeats a recorded run, envelopes come from there and none is sent. */
  replay?: (() => RunReplay | undefined) | undefined;
}

/**
 * Bridges the local `MessageBus` with a `FederationTransport`.
 *
 * Outbound: when an agent tool publishes a message addressed to a remote
 * `worldId:agentId`, the `MessageBus` external router (set by `start()`)
 * forwards it here, we serialize an envelope, and hand it to the transport.
 *
 * Inbound: envelopes that are malformed, repeated, not addressed to this
 * world or not from a configured peer are dropped on arrival. The others are
 * buffered in `FederationInboundQueue`, up to a limit. The
 * `TickOrchestrator` calls `drainInbound(tick)` at the start of every tick,
 * which translates each envelope into a local `Message` and publishes it
 * through the bus. Envelopes addressed to unknown agents are dropped with a
 * warning (no crash).
 *
 * In a tick of the engine, envelopes wait for the end of the tick. What another
 * world has received is then always in the journal of this one.
 */
export class FederationBus {
  private readonly inboundQueue: FederationInboundQueue;
  private readonly peers: ReadonlySet<string>;
  private readonly seen = new Set<string>();
  private readonly delivered = new Set<string>();
  private readonly dropped = new Map<string, number>();
  private unsubscribe: Unsubscribe | undefined;
  private started = false;
  private connected = false;
  /** Of the current tick. Undefined outside a tick: then envelopes leave at once. */
  private outbox: CrossWorldEnvelope[] | undefined;
  private sending: Promise<void> = Promise.resolve();
  private readonly meeting: ResumeMeeting | undefined;

  constructor(private readonly options: FederationBusOptions) {
    const { worldId } = worldNodeSchema.pick({ worldId: true }).parse(options.worldNode);
    this.inboundQueue = new FederationInboundQueue(options.maxInboundQueue ?? DEFAULT_MAX_INBOUND_QUEUE);
    this.peers = new Set((options.peers ?? []).filter((peer) => peer !== worldId));
    if (options.boundary) this.meeting = new ResumeMeeting(worldId, options.boundary);
  }

  get worldNode(): WorldNode {
    return this.options.worldNode;
  }

  get transport(): FederationTransport {
    return this.options.transport;
  }

  inboundSize(): number {
    return this.inboundQueue.size();
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    if (this.options.peers === undefined) {
      console.warn(
        `[FederationBus] world "${this.options.worldNode.worldId}" accepts no inbound messages: list the worlds it trusts in "peers".`,
      );
    }

    for (const envelope of this.options.boundary?.inTransit ?? []) {
      // Not limited: they had already been accepted by the transport.
      if (!this.accepts(envelope)) continue;
      this.inboundQueue.push(envelope, Infinity);
      remember(this.seen, envelope);
    }
    const replay = this.options.replay?.();
    if (!replay || replay.goesLive) await this.connect();

    this.options.messageBus.setExternalRouter(
      this.options.worldNode.worldId,
      (msg) => this.handleOutbound(msg),
    );
  }

  private async connect(): Promise<void> {
    this.connected = true;
    this.unsubscribe = await this.options.transport.subscribe(
      this.options.worldNode.worldId,
      async (envelope: CrossWorldEnvelope) => {
        this.receive(envelope);
      },
    );
    await this.options.transport.registerNode(this.options.worldNode);
    await this.meeting?.everybody((envelope) => this.options.transport.publish(envelope));
  }

  /** From here to {@link release}, envelopes wait. */
  hold(): void {
    this.outbox ??= [];
  }

  /** The tick is over and written: what it sent can leave. Does not wait for the transport. */
  release(): void {
    const envelopes = this.outbox ?? [];
    this.outbox = undefined;
    for (const envelope of envelopes) this.send(envelope);
  }

  private send(envelope: CrossWorldEnvelope): void {
    if (this.options.sends !== false && !this.options.replay?.()?.active) this.transmit(envelope);
  }

  private transmit(envelope: CrossWorldEnvelope): void {
    this.sending = this.sending.then(async () => {
      try {
        await this.options.transport.publish(envelope);
      } catch (err) {
        console.warn("[FederationBus] transport.publish threw:", err);
      }
    });
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.started = false;
    // Of a tick that failed. It is played again if the world resumes.
    this.outbox = undefined;
    await this.sending;

    this.options.messageBus.setExternalRouter(
      this.options.worldNode.worldId,
      undefined,
    );

    if (this.unsubscribe) {
      try {
        await this.unsubscribe();
      } catch (err) {
        console.warn("[FederationBus] unsubscribe threw:", err);
      }
      this.unsubscribe = undefined;
    }

    if (!this.connected) return;
    try {
      await this.options.transport.unregisterNode(
        this.options.worldNode.worldId,
      );
    } catch (err) {
      console.warn("[FederationBus] unregisterNode threw:", err);
    }
  }

  /**
   * Drains the inbound queue and injects each envelope into the local bus
   * as a Message. Called by `TickOrchestrator` at the start of each tick.
   */
  async drainInbound(tick: number): Promise<void> {
    this.reportDropped();

    const replay = this.options.replay?.();
    for (const validated of replay?.active ? replay.arrivals() : this.inboundQueue.drain()) {
      // A copy can arrive while the world still repeats the tick in which it read the first one.
      if (this.delivered.has(keyOf(validated))) continue;
      remember(this.delivered, validated);
      remember(this.seen, validated);
      this.options.onArrival?.(validated);
      if (
        validated.toAgentId !== "*"
        && !this.options.hasLocalAgent(validated.toAgentId)
      ) {
        console.warn(
          `[FederationBus] dropping envelope ${validated.id} → ${validated.toWorldId}:${validated.toAgentId} (agent not found)`,
        );
        continue;
      }

      const localMessage = this.envelopeToMessage(validated, tick);
      this.options.messageBus.publish(localMessage);

      await this.options.pluginRegistry.runHook(
        "onCrossWorldMessage",
        validated,
        "inbound",
      );
    }
  }

  /** Decides on arrival, so that unwanted traffic never takes up room in the queue. */
  private receive(input: unknown): void {
    const parsed = crossWorldEnvelopeSchema.safeParse(input);
    if (!parsed.success) return this.drop("malformed");
    const envelope = parsed.data as CrossWorldEnvelope;

    if (envelope.channel === "resume") return this.meet(envelope);
    if (!this.accepts(envelope)) return;
    if (!this.inboundQueue.push(envelope)) return this.drop("queue full");
    remember(this.seen, envelope);
  }

  private meet(envelope: CrossWorldEnvelope): void {
    if (envelope.toWorldId !== this.options.worldNode.worldId) return this.drop("addressed to another world");
    // A transport can repeat a question, and two answers for each would never end.
    if (this.seen.has(keyOf(envelope))) return this.drop("duplicate");
    remember(this.seen, envelope);
    const answer = this.meeting ? this.meeting.receive(envelope) : answerWithoutBoundary(envelope);
    if (answer) this.transmit(answer);
  }

  private accepts(envelope: CrossWorldEnvelope): boolean {
    const reason = envelope.toWorldId !== this.options.worldNode.worldId ? "addressed to another world"
      : !this.peers.has(envelope.fromWorldId) ? "not from a configured peer"
        : this.seen.has(keyOf(envelope)) ? "duplicate"
          : undefined;
    if (reason) this.drop(reason);
    return !reason;
  }

  private drop(reason: string): void {
    this.dropped.set(reason, (this.dropped.get(reason) ?? 0) + 1);
  }

  /** One line per tick: a line per envelope would let a sender flood the log. */
  private reportDropped(): void {
    if (this.dropped.size === 0) return;
    const summary = [...this.dropped].map(([reason, count]) => `${count} ${reason}`).join(", ");
    this.dropped.clear();
    console.warn(`[FederationBus] dropped inbound envelopes: ${summary}`);
  }

  private envelopeToMessage(
    envelope: CrossWorldEnvelope,
    tick: number,
  ): Message {
    const senderId = format(envelope.fromWorldId, envelope.fromAgentId);
    const messageType = mapChannelToMessageType(envelope.channel);
    const content = extractStringContent(envelope.payload);

    const meta: Record<string, unknown> = {
      sourceWorld: envelope.fromWorldId,
      federationEnvelopeId: envelope.id,
      federationChannel: envelope.channel,
      payload: envelope.payload,
    };
    if (envelope.correlationId !== undefined) {
      meta.federationCorrelationId = envelope.correlationId;
    }

    return {
      id: createMessageId(),
      from: senderId,
      to: envelope.toAgentId === "*" ? "*" : envelope.toAgentId,
      type: messageType,
      content,
      tick,
      metadata: meta,
    };
  }

  private async handleOutbound(message: Message): Promise<void> {
    if (message.to === "*") return; // local broadcast, never federated

    const parsed = parse(message.to);
    if (!parsed) return;

    const channel = pickOutboundChannel(message);

    const envelope: CrossWorldEnvelope = {
      id: this.options.createId?.(message) ?? randomUUID(),
      fromWorldId: this.options.worldNode.worldId,
      toWorldId: parsed.worldId,
      fromAgentId: message.from,
      toAgentId: parsed.agentId,
      channel,
      payload: { content: message.content, ...sanitizeOutboundMetadata(message.metadata) },
      sentAtTick: this.options.getCurrentTick(),
      sentAtRealTime: (this.options.now?.() ?? new Date()).toISOString(),
      ...(message.metadata?.federationCorrelationId
        ? { correlationId: message.metadata.federationCorrelationId }
        : {}),
    };

    try {
      crossWorldEnvelopeSchema.parse(envelope);
    } catch (err) {
      const reason =
        err instanceof z.ZodError ? err.issues : (err as Error).message;
      console.warn(
        "[FederationBus] outbound envelope failed validation, dropped:",
        reason,
      );
      return;
    }

    this.options.onDeparture?.(envelope, message);
    if (this.outbox) this.outbox.push(envelope);
    else this.send(envelope);

    await this.options.pluginRegistry.runHook(
      "onCrossWorldMessage",
      envelope,
      "outbound",
    );
  }
}

function remember(keys: Set<string>, envelope: CrossWorldEnvelope): void {
  keys.add(keyOf(envelope));
  if (keys.size <= SEEN_LIMIT) return;
  const oldest = keys.values().next().value;
  if (oldest !== undefined) keys.delete(oldest);
}

function keyOf({ fromWorldId, id }: CrossWorldEnvelope): string {
  return `${fromWorldId}:${id}`;
}

function mapChannelToMessageType(channel: CrossWorldChannel): MessageType {
  switch (channel) {
    case "sms":
    case "email":
      return "sms";
    case "call_request":
    case "system":
    case "resume":
      return "system";
    case "call_turn":
      return "call_transcript";
  }
}

function pickOutboundChannel(message: Message): CrossWorldChannel {
  const explicit = message.metadata?.federationChannel;
  if (explicit !== undefined) return explicit;
  switch (message.type) {
    case "sms":
      return "sms";
    case "call_transcript":
      return "call_turn";
    default:
      return "system";
  }
}

function extractStringContent(payload: unknown): string {
  if (
    payload !== null
    && typeof payload === "object"
    && "content" in payload
    && typeof (payload as { content: unknown }).content === "string"
  ) {
    return (payload as { content: string }).content;
  }
  if (typeof payload === "string") return payload;
  try {
    return JSON.stringify(payload) ?? "";
  } catch {
    return String(payload);
  }
}

function sanitizeOutboundMetadata(
  metadata: Message["metadata"],
): { metadata?: Record<string, unknown> } {
  if (!metadata) return {};
  // Strip federation-internal hints — they would be re-derived by the receiver.
  const FEDERATION_KEYS = new Set([
    "federationChannel",
    "federationCorrelationId",
    "sourceWorld",
    "federationEnvelopeId",
  ]);
  const rest: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(metadata)) {
    if (!FEDERATION_KEYS.has(k)) rest[k] = v;
  }
  if (Object.keys(rest).length === 0) return {};
  return { metadata: rest };
}
