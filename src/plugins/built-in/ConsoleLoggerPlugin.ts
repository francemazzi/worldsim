import type { WorldSimPlugin } from "../../types/PluginTypes.js";

export const ConsoleLoggerPlugin: WorldSimPlugin = {
  name: "console-logger",
  version: "1.0.0",

  async onWorldTick(tick, ctx) {
    console.log(`[WorldSim] Tick ${tick} — World: ${ctx.worldId}`);
  },

  async afterCommit(action) {
    console.log(`[WorldSim] Agent ${action.agentId}: ${action.actionType}`);
  },

  async onRejected(action, { reason }) {
    console.log(`[WorldSim] Agent ${action.agentId}: ${action.actionType} rejected (${reason})`);
  },

  async onAgentStatusChange(event, oldStatus, newStatus) {
    const icons: Record<string, string> = {
      "agent:start": "▶",
      "agent:pause": "⏸",
      "agent:resume": "▶",
      "agent:stop": "⏹",
    };
    const icon = icons[event.type] ?? "?";
    console.log(
      `[WorldSim] ${icon} Agent ${event.agentId}: ${oldStatus} → ${newStatus}` +
        (event.reason ? ` (${event.reason})` : "") +
        ` [by: ${event.requestedBy}]`,
    );
  },

  async onCrossWorldMessage(envelope, direction) {
    const arrow = direction === "outbound" ? "→" : "←";
    const peer =
      direction === "outbound"
        ? `${envelope.toWorldId}:${envelope.toAgentId}`
        : `${envelope.fromWorldId}:${envelope.fromAgentId}`;
    const local =
      direction === "outbound"
        ? `${envelope.fromWorldId}:${envelope.fromAgentId}`
        : `${envelope.toWorldId}:${envelope.toAgentId}`;
    console.log(
      `[WorldSim][fed] ${local} ${arrow} ${peer} (${envelope.channel}, env=${envelope.id})`,
    );
  },

  async onWorldStop(ctx, events) {
    const byType = events.reduce<Record<string, number>>((acc, e) => {
      acc[e.type] = (acc[e.type] ?? 0) + 1;
      return acc;
    }, {});
    console.log(`[WorldSim] World stopped after ${ctx.tickCount} ticks`);
    console.log(`[WorldSim] Events summary:`, byType);
  },
};
