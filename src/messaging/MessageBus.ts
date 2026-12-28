import mitt, { type Emitter } from "mitt";
import { frozenCopy } from "../agents/internal/cloneState.js";
import { isPrivateMessage, type Message, type MessageMetadata } from "./Message.js";
import {
  isExternal,
  stripLocalPrefix,
} from "../federation/FederatedAgentId.js";
import {
  compareTimelineMetadata,
  IntraTickTimeline,
} from "../engine/IntraTickTimeline.js";

type BusEvents = {
  message: Message;
};

let messageIdCounter = 0;

export function createMessageId(): string {
  messageIdCounter += 1;
  return `msg-${Date.now()}-${messageIdCounter}`;
}

interface PendingMessage {
  message: Message;
  /** First tick in which the recipient can read it. */
  visibleFrom: number;
}

export interface MessageBusOptions {
  /** Ticks a private message waits to be read after it becomes visible. Default: no limit. */
  privateMessageTtlTicks?: number | undefined;
  /** Every message, also the ones for other worlds. */
  onPublish?: ((message: Message) => void) | undefined;
  onPrivateMessageExpired?: ((message: Message) => void) | undefined;
}

export type ExternalRouter = (message: Message) => void | Promise<void>;

export class MessageBus {
  private emitter: Emitter<BusEvents> = mitt<BusEvents>();
  private tickMessages: Map<number, Message[]> = new Map();
  private recipientIndex: Map<number, Map<string, Message[]>> = new Map();
  private broadcastMessages: Map<number, Message[]> = new Map();
  /** Private messages not read yet, by recipient. They outlive the tick. */
  private pendingPrivate: Map<string, PendingMessage[]> = new Map();
  private readonly removedRecipients: Set<string> = new Set();
  private agentsRunning = false;
  private _currentTick = 0;
  private externalRouter:
    | { localWorldId: string; handler: ExternalRouter }
    | undefined;

  constructor(
    private readonly timeline: IntraTickTimeline = new IntraTickTimeline(),
    private readonly options: MessageBusOptions = {},
  ) {}

  /**
   * Wires the bus to a federation transport. When a published message has a
   * `to` of the form `worldId:agentId` and that `worldId` is not the local one,
   * the message is handed to `handler` instead of being delivered locally.
   * Local-prefixed addresses (`localWorldId:agentId`) are stripped to the bare
   * agent id before being dispatched normally.
   *
   * Calling this twice replaces the previous router. Pass `undefined` to detach.
   */
  setExternalRouter(
    localWorldId: string,
    handler: ExternalRouter | undefined,
  ): void {
    if (handler === undefined) {
      this.externalRouter = undefined;
      return;
    }
    this.externalRouter = { localWorldId, handler };
  }

  get currentTick(): number {
    return this._currentTick;
  }

  newTick(tick: number): void {
    this.tickMessages.delete(this._currentTick);
    this.recipientIndex.delete(this._currentTick);
    this.broadcastMessages.delete(this._currentTick);
    this._currentTick = tick;
    this.timeline.reset(tick);
    this.tickMessages.set(tick, []);
    this.recipientIndex.set(tick, new Map());
    this.broadcastMessages.set(tick, []);
    this.agentsRunning = false;
    this.expirePrivate(tick);
  }

  /**
   * From here to the next tick, private messages are delivered on the next tick:
   * what an agent reads must not depend on who ran first.
   */
  startAgentPhase(): void {
    this.agentsRunning = true;
  }

  publish(message: Message): void {
    // Federation routing — only when an external router is configured AND
    // the destination is a federated id whose world is not the local one.
    if (this.externalRouter && message.to !== "*") {
      const router = this.externalRouter;
      if (isExternal(message.to, router.localWorldId)) {
        this.options.onPublish?.(message);
        // Fire-and-forget: the FederationBus is responsible for awaiting its
        // own transport and reporting errors. We do not block the publisher.
        try {
          void Promise.resolve(router.handler(message)).catch(
            (err: unknown) => {
              console.warn("[MessageBus] external router threw:", err);
            },
          );
        } catch (err) {
          console.warn("[MessageBus] external router threw:", err);
        }
        return;
      }
      // Local-prefixed address → strip to the bare local agent id.
      const localTo = stripLocalPrefix(message.to, router.localWorldId);
      if (localTo !== message.to) {
        message = { ...message, to: localTo };
      }
    }

    message = Object.freeze({ ...message, metadata: this.sharedMetadata(message.metadata) });

    this.options.onPublish?.(message);
    const msgs = this.tickMessages.get(this._currentTick);
    if (msgs) {
      msgs.push(message);
    } else {
      this.tickMessages.set(this._currentTick, [message]);
    }

    // Maintain secondary indexes
    if (message.to === "*") {
      const bcasts = this.broadcastMessages.get(this._currentTick);
      if (bcasts) {
        bcasts.push(message);
      } else {
        this.broadcastMessages.set(this._currentTick, [message]);
      }
    } else if (!this.canReceive(message.to)) {
      // Observers still see it, but nobody will ever read it.
    } else if (isPrivateMessage(message)) {
      const pending = this.pendingPrivate.get(message.to) ?? [];
      pending.push({
        message,
        visibleFrom: this.agentsRunning ? this._currentTick + 1 : this._currentTick,
      });
      this.pendingPrivate.set(message.to, pending);
    } else {
      const tickIdx = this.recipientIndex.get(this._currentTick);
      if (tickIdx) {
        const arr = tickIdx.get(message.to);
        if (arr) {
          arr.push(message);
        } else {
          tickIdx.set(message.to, [message]);
        }
      }
    }

    this.emitter.emit("message", message);
  }

  subscribe(
    agentId: string,
    handler: (msg: Message) => void,
  ): () => void {
    const wrappedHandler = (msg: Message): void => {
      if (msg.to === agentId || msg.to === "*") {
        handler(msg);
      }
    };
    this.emitter.on("message", wrappedHandler);
    return () => this.emitter.off("message", wrappedHandler);
  }

  /**
   * Returns messages for a specific agent on a given tick, with the private
   * ones it has not read yet. Call {@link markRead} once the agent has seen them.
   */
  getMessages(agentId: string, tick: number): Message[] {
    const directed = [
      ...(this.recipientIndex.get(tick)?.get(agentId) ?? []),
      ...this.readablePrivate(agentId, tick),
    ];
    const broadcasts = this.broadcastMessages.get(tick) ?? [];
    if (directed.length === 0) return sortMessagesByTimeline(broadcasts);
    if (broadcasts.length === 0) return sortMessagesByTimeline(directed);
    return sortMessagesByTimeline([...directed, ...broadcasts]);
  }

  /**
   * Returns message count for a specific agent on a given tick.
   */
  getMessageCount(agentId: string, tick: number): number {
    const directedCount = this.recipientIndex.get(tick)?.get(agentId)?.length ?? 0;
    const broadcastCount = this.broadcastMessages.get(tick)?.length ?? 0;
    return directedCount + broadcastCount + this.readablePrivate(agentId, tick).length;
  }

  /** Private messages are delivered once: the ones in the list will not be returned again. */
  markRead(agentId: string, messages: readonly Message[]): void {
    const pending = this.pendingPrivate.get(agentId);
    if (!pending) return;
    const read = new Set(messages.map((message) => message.id));
    this.setPending(agentId, pending.filter(({ message }) => !read.has(message.id)));
  }

  /** The agent is gone: its private messages are discarded, now and later. */
  removeRecipient(agentId: string): void {
    this.removedRecipients.add(agentId);
    this.pendingPrivate.delete(agentId);
  }

  canReceive(agentId: string): boolean {
    return !this.removedRecipients.has(agentId);
  }

  broadcast(message: Omit<Message, "to">): void {
    this.publish({ ...message, to: "*" });
  }

  /**
   * Publishes a message to a specific set of recipients. The messages differ
   * only in `to`: content and metadata are one record, shared and immutable.
   *
   * @param projections What a recipient reads instead of `message.content`,
   *   when it is not admitted to all of it.
   */
  publishToGroup(
    message: Omit<Message, "to">,
    recipientIds: string[],
    projections?: ReadonlyMap<string, string>,
  ): void {
    const metadata = this.sharedMetadata(message.metadata);
    for (const to of recipientIds) {
      this.publish({ ...message, content: projections?.get(to) ?? message.content, metadata, to });
    }
  }

  getAllMessagesForTick(tick: number): Message[] {
    return sortMessagesByTimeline(this.tickMessages.get(tick) ?? []);
  }

  clear(): void {
    this.tickMessages.clear();
    this.recipientIndex.clear();
    this.broadcastMessages.clear();
    this.pendingPrivate.clear();
    this.removedRecipients.clear();
    this.agentsRunning = false;
    this._currentTick = 0;
    this.emitter.all.clear();
  }

  private readablePrivate(agentId: string, tick: number): Message[] {
    return (this.pendingPrivate.get(agentId) ?? [])
      .filter(({ visibleFrom }) => visibleFrom <= tick)
      .map(({ message }) => message);
  }

  private expirePrivate(tick: number): void {
    const ttl = this.options.privateMessageTtlTicks;
    if (ttl == null) return;
    for (const [agentId, pending] of this.pendingPrivate) {
      const kept = pending.filter(({ visibleFrom }) => tick < visibleFrom + ttl);
      for (const entry of pending) {
        if (!kept.includes(entry)) this.options.onPrivateMessageExpired?.(entry.message);
      }
      this.setPending(agentId, kept);
    }
  }

  private setPending(agentId: string, pending: PendingMessage[]): void {
    if (pending.length > 0) this.pendingPrivate.set(agentId, pending);
    else this.pendingPrivate.delete(agentId);
  }

  /** The metadata with its place in the timeline, in a form that many messages can share. */
  private sharedMetadata(metadata: MessageMetadata | undefined): MessageMetadata {
    const stamped = typeof metadata?.tickSequence === "number"
      && typeof metadata.simulatedAtOffsetMs === "number";
    if (stamped) return Object.isFrozen(metadata) ? metadata : frozenCopy(metadata);

    const stamp = this.timeline.nextEvent();
    return frozenCopy({ ...metadata, ...stamp, actionAtOffsetMs: stamp.simulatedAtOffsetMs });
  }
}

export function sortMessagesByTimeline(messages: Message[]): Message[] {
  return [...messages].sort((a, b) => {
    // Intra-tick offsets restart every tick, and private messages may be older.
    if (a.tick !== b.tick) return a.tick - b.tick;
    const temporal = compareTimelineMetadata(a.metadata, b.metadata);
    if (temporal !== 0) return temporal;
    return a.id.localeCompare(b.id);
  });
}
