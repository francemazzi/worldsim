import type { AgentStatus } from "../../types/AgentTypes.js";
import type { TimelineMetadata } from "../../types/TimelineTypes.js";
import type { ControlSignal } from "../ControlChannel.js";
import type { WorldEngineRuntime } from "./WorldEngineRuntime.js";

export class ControlEventApplier {
  constructor(
    private runtime: WorldEngineRuntime,
    private logEvent: (type: string, agentId: string, payload: unknown, metadata?: TimelineMetadata) => void,
  ) {}

  apply(tick: number): void {
    for (const signal of this.runtime.controlChannel.drain()) {
      if (!this.isAuthorized(signal)) continue;
      const { event } = signal;

      const target = this.runtime.agentRegistry.get(event.agentId);
      if (!target) continue;

      const oldStatus = target.status;

      switch (event.type) {
        case "agent:pause":
          target.pause(tick, event.requestedBy);
          break;
        case "agent:resume":
          target.resume(tick, event.requestedBy);
          break;
        case "agent:stop":
          target.stop(tick, event.requestedBy);
          this.runtime.agentRegistry.remove(event.agentId);
          this.runtime.personAgents = this.runtime.personAgents.filter(
            (p) => p.id !== event.agentId,
          );
          break;
      }

      const newStatus = event.type === "agent:stop" ? "stopped" : target.status;

      this.logEvent(event.type, event.agentId, {
        requestedBy: event.requestedBy,
        reason: event.reason,
      }, event.metadata);

      this.runtime.pluginRegistry.runHook(
        "onAgentStatusChange",
        event,
        oldStatus,
        newStatus as AgentStatus,
      );
    }
  }

  /**
   * A control agent's request comes from a model, which other agents can try to talk into
   * anything. It may act on persons, never on the agents that watch them.
   */
  private isAuthorized({ origin, event }: ControlSignal): boolean {
    if (origin === "lifecycle") return true;
    return (
      this.runtime.controlAgents.some((agent) => agent.id === event.requestedBy)
      && this.runtime.agentRegistry.get(event.agentId)?.role === "person"
    );
  }
}
