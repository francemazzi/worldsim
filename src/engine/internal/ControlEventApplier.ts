import type { AgentStatus } from "../../types/AgentTypes.js";
import type { TimelineMetadata } from "../../types/TimelineTypes.js";
import type { ControlSignal } from "../ControlChannel.js";
import { retireAgent } from "./retireAgent.js";
import type { WorldEngineRuntime } from "./WorldEngineRuntime.js";

export class ControlEventApplier {
  constructor(
    private runtime: WorldEngineRuntime,
    private logEvent: (type: string, agentId: string, payload: unknown, metadata?: TimelineMetadata) => void,
  ) {}

  /**
   * Applies the requests of this tick, once each, and waits for the hooks. It is the last step of
   * the tick: a request made at tick N, also during the evaluation, is in force from tick N+1.
   */
  async apply(tick: number): Promise<void> {
    for (const signal of this.runtime.controlChannel.drain()) {
      if (!this.isAuthorized(signal)) continue;
      const { origin, event } = signal;

      const target = this.runtime.agentRegistry.get(event.agentId);
      if (!target) continue;

      const oldStatus = target.status;
      this.runtime.controlChannel.withoutQueue(() => {
        switch (event.type) {
          case "agent:pause":
            target.pause(tick, event.requestedBy);
            break;
          case "agent:resume":
            target.resume(tick, event.requestedBy);
            break;
          case "agent:stop":
            target.stop(tick, event.requestedBy);
            break;
        }
      });
      if (event.type === "agent:stop") retireAgent(this.runtime, event.agentId);

      const newStatus = event.type === "agent:stop" ? "stopped" : target.status;
      // The state of a lifecycle event has already changed. A request may ask for what is already so.
      if (origin === "governance" && newStatus === oldStatus) continue;

      this.logEvent(event.type, event.agentId, {
        requestedBy: event.requestedBy,
        reason: event.reason,
      }, event.metadata);

      await this.runtime.pluginRegistry.runHook(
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
