import { createWorldId } from "../engine/worldScope.js";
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

/** Agents send their status here. The engine has its own channel, so nobody reads it. */
const ENGINE_ADDRESS = "world-engine";


export function createMessageId(): string {
  return createWorldId("msg");
}

interface PendingMessage {
  message: Message;
  /** First tick in which it can be read. */
  visibleFrom: number;
  /** Order of publication. */
  order: number;
}

export interface MessageBusOptions {
  /** Ticks a private message waits to be read after it becomes visible. Default: no limit. */
  privateMessageTtlTicks?: number | undefined;
  /** The same for speech and announcements. Default: no limit. */
  speechTtlTicks?: number | undefined;
  /** Ticks in which the copy of a stimulus can be read: as long as the stimulus lasts. Default: 1. */
  stimulusTtlTicks?: number | undefined;
  /**
   * Messages kept for an agent that did not read them when they arrived, and announcements kept for
   * all. The oldest go first. Default: 100.
   */
  maxUnread?: number | undefined;
  /** Every message, also the ones for other worlds. */
  onPublish?: ((message: Message) => void) | undefined;
  /** A message for one agent was dropped before it read it. */
  onMessageExpired?: ((message: Message, reason: "too_old" | "too_many") => void) | undefined;
}

export type ExternalRouter = (message: Message) => void | Promise<void>;

export class MessageBus {
  private emitter: Emitter<BusEvents> = mitt<BusEvents>();
  private tickMessages: Map<number, Message[]> = new Map();
  /** Not read yet, by recipient. */
  private unread: Map<string, PendingMessage[]> = new Map();
  private announcements: PendingMessage[] = [];
  /** The last announcement each agent has read. */
  private readonly lastAnnouncement: Map<string, number> = new Map();
  private published = 0;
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

  newTick(tick: number, startedAt?: Date): void {
    this.tickMessages.delete(this._currentTick);
    this._currentTick = tick;
    this.timeline.reset(tick, startedAt);
    this.tickMessages.set(tick, []);
    this.agentsRunning = false;
    this.expire(tick);
  }

  /**
   * From here to the next tick, messages are delivered on the next tick: what an
   * agent reads must not depend on who ran first.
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

    const pending: PendingMessage = {
      message,
      visibleFrom: this.agentsRunning ? this._currentTick + 1 : this._currentTick,
      order: ++this.published,
    };
    if (message.to === "*") {
      this.announcements.push(pending);
    } else if (this.canReceive(message.to) && message.to !== ENGINE_ADDRESS) {
      // Observers still see the others, but nobody will ever read them.
      const unread = this.unread.get(message.to);
      if (unread) unread.push(pending);
      else this.unread.set(message.to, [pending]);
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
   * Returns the messages that an agent can read on a given tick and has not read
   * yet. Call {@link markRead} once the agent has seen them.
   */
  getMessages(agentId: string, tick: number): Message[] {
    return sortMessagesByTimeline(this.readable(agentId, tick).map(({ message }) => message));
  }

  /**
   * Returns message count for a specific agent on a given tick.
   */
  getMessageCount(agentId: string, tick: number): number {
    return this.readable(agentId, tick).length;
  }

  /** Messages are delivered once: the ones in the list will not be returned again. */
  markRead(agentId: string, messages: readonly Message[]): void {
    const read = new Set(messages);
    const last = this.announcements.filter(({ message }) => read.has(message)).at(-1);
    if (last) this.lastAnnouncement.set(agentId, last.order);
    const unread = this.unread.get(agentId);
    if (unread) this.setUnread(agentId, unread.filter(({ message }) => !read.has(message)));
  }

  /** The agent is gone: its messages are discarded, now and later. */
  removeRecipient(agentId: string): void {
    this.removedRecipients.add(agentId);
    this.unread.delete(agentId);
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
    this.unread.clear();
    this.announcements = [];
    this.lastAnnouncement.clear();
    this.removedRecipients.clear();
    this.agentsRunning = false;
    this._currentTick = 0;
    this.emitter.all.clear();
  }

  private readable(agentId: string, tick: number): PendingMessage[] {
    const lastRead = this.lastAnnouncement.get(agentId) ?? 0;
    return [
      ...this.unread.get(agentId) ?? [],
      ...this.announcements.filter(({ message, order }) => order > lastRead && message.from !== agentId),
    ].filter(({ visibleFrom }) => visibleFrom <= tick);
  }

  private expire(tick: number): void {
    const isFresh = ({ message, visibleFrom }: PendingMessage): boolean => {
      const ttl = this.ttlOf(message);
      return ttl === undefined || tick < visibleFrom + ttl;
    };
    // What arrives now is never too much: only what was already there can be.
    const within = (entries: PendingMessage[]): PendingMessage[] => {
      const missed = entries.filter(({ visibleFrom }) => visibleFrom < tick);
      const dropped = new Set(missed.slice(0, Math.max(0, missed.length - (this.options.maxUnread ?? 100))));
      return entries.filter((entry) => !dropped.has(entry));
    };
    this.announcements = within(this.announcements.filter(isFresh));
    for (const [agentId, unread] of this.unread) {
      const fresh = unread.filter(isFresh);
      const kept = new Set(within(fresh));
      for (const entry of unread) {
        // When the stimulus itself is gone, its copy is not a missed message.
        if (kept.has(entry) || isStimulusCopy(entry.message)) continue;
        this.options.onMessageExpired?.(entry.message, fresh.includes(entry) ? "too_many" : "too_old");
      }
      this.setUnread(agentId, [...kept]);
    }
  }

  private ttlOf(message: Message): number | undefined {
    if (isPrivateMessage(message)) return this.options.privateMessageTtlTicks;
    return isStimulusCopy(message) ? this.options.stimulusTtlTicks ?? 1 : this.options.speechTtlTicks;
  }

  private setUnread(agentId: string, unread: PendingMessage[]): void {
    if (unread.length > 0) this.unread.set(agentId, unread);
    else this.unread.delete(agentId);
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

/** The router copies speech that travels as a stimulus into a message for each listener. */
function isStimulusCopy(message: Message): boolean {
  return message.metadata?.stimulusId != null;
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
