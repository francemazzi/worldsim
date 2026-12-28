import type { NumberedEvent, WorldUpdate } from "../streaming/types.js";
import type { StudioRun } from "./MultiWorldRegistry.js";

/** Ten times a second is as often as a person can read. */
const FRAME_MS = 100;

const CHANGES_STATUS = new Set([
  "agent:pause", "agent:resume", "agent:stop",
  "agent:paused", "agent:resumed", "agent:stopped",
]);

/** Sends what a run logs in one frame as one update, in order. */
export class LiveUpdates {
  private events: NumberedEvent[] = [];
  private changed = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly run: StudioRun,
    private readonly send: (update: WorldUpdate) => void,
    private readonly frameMs = FRAME_MS,
  ) {
    run.engine.on("event", (event) => {
      this.events.push(forPage({ ...event, seq: run.eventCount++ }));
      if (event.agentId && CHANGES_STATUS.has(event.type)) this.changed.add(event.agentId);
      this.schedule();
    });
    run.engine.on("tick", (tick) => {
      run.tick = tick;
      this.schedule();
    });
  }

  /** Sends what is waiting without the rest of the frame. */
  flush(): void {
    if (!this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    const statuses = this.run.engine.getAgentStatuses();
    const all = Object.values(statuses);
    const update: WorldUpdate = {
      worldId: this.run.worldId,
      runId: this.run.runId,
      status: this.run.engine.getStatus(),
      tick: this.run.tick,
      activeAgents: all.filter((status) => status === "running" || status === "idle").length,
      totalAgents: all.length,
      eventCount: this.run.eventCount,
      events: this.events,
      statuses: Object.fromEntries([...this.changed].flatMap((id) => statuses[id] ? [[id, statuses[id]]] : [])),
      timestamp: new Date().toISOString(),
    };
    this.events = [];
    this.changed.clear();
    this.send(update);
  }

  private schedule(): void {
    this.timer ??= setTimeout(() => this.flush(), this.frameMs).unref();
  }
}

/**
 * Without the ids of the messages the agent had read. In a crowd they are most of an event and the
 * page does not show them. `/api/events` has them.
 */
export function forPage(event: NumberedEvent): NumberedEvent {
  if (!event.metadata?.observedMessageIds) return event;
  const { observedMessageIds: _, ...metadata } = event.metadata;
  return { ...event, metadata };
}

/** The log with the number of each event. The log keeps the last ones, so it may not start at 0. */
export function numberedLog(run: StudioRun): NumberedEvent[] {
  const log = run.engine.getEventLog();
  const first = run.eventCount - log.length;
  return log.map((event, i) => ({ ...event, seq: first + i }));
}
