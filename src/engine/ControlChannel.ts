import type { AgentControlEvent } from "../types/AgentTypes.js";
import type { IntraTickTimeline } from "./IntraTickTimeline.js";

/**
 * - `lifecycle`: an agent reports that its own state changed.
 * - `governance`: a control agent asks to change someone else's state.
 */
export type ControlSignalOrigin = "lifecycle" | "governance";

export interface ControlSignal {
  origin: ControlSignalOrigin;
  event: AgentControlEvent;
}

/**
 * Carries control events from agents to the engine (ADR 016).
 *
 * It is deliberately not part of the `MessageBus`: anything an agent, a tool or a federation peer
 * can address, it can also forge. Only engine code holds a reference to the channel, and the
 * messages that agents still send to `world-engine` are notifications nobody obeys.
 */
export class ControlChannel {
  private signals: ControlSignal[] = [];
  private muted = false;

  constructor(private readonly timeline: IntraTickTimeline) {}

  /** Queues an event and returns it with its place in the tick's timeline. */
  send(origin: ControlSignalOrigin, event: AgentControlEvent): AgentControlEvent {
    const stamp = this.timeline.nextEvent();
    const stamped = { ...event, metadata: { ...stamp, actionAtOffsetMs: stamp.simulatedAtOffsetMs } };
    if (!this.muted) this.signals.push({ origin, event: stamped });
    return stamped;
  }

  /** For the engine's own changes: it already knows about them, so nothing is queued. */
  withoutQueue(change: () => void): void {
    this.muted = true;
    try {
      change();
    } finally {
      this.muted = false;
    }
  }

  drain(): ControlSignal[] {
    return this.signals.splice(0);
  }

  clear(): void {
    this.signals = [];
  }
}
