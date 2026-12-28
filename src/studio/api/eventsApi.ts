import { averageLatencyMs } from "../../llm/usage.js";
import type { StudioRouter } from "../StudioRouter.js";
import { json } from "../StudioRouter.js";
import { numberedLog } from "../LiveUpdates.js";
import type { WithRun } from "../withRun.js";
import { compareTimelineMetadata } from "../../engine/IntraTickTimeline.js";

export function registerEventsApi(router: StudioRouter, withRun: WithRun): void {
  router.get("/api/events", withRun(async (run, _req, res, _params, query) => {
    const limit = Math.min(parseInt(query.limit ?? "200", 10), 1000);
    const offset = parseInt(query.offset ?? "0", 10);
    const typeFilter = query.type ?? null;
    const agentFilter = query.agent ?? null;

    // Unlike an offset, a number still means the same event after new ones have come in.
    const before = parseInt(query.before ?? "", 10);

    let events = numberedLog(run);
    if (!Number.isNaN(before)) {
      events = events.filter((e) => e.seq < before);
    }

    if (typeFilter) {
      events = events.filter((e) => e.type === typeFilter);
    }
    if (agentFilter) {
      events = events.filter((e) => e.agentId === agentFilter);
    }

    const total = events.length;
    // Taken in the order they were logged, so that no event falls between two pages.
    const end = Math.max(0, total - offset);
    const paged = events.slice(Math.max(0, end - limit), end);

    // Newest first, with deterministic intra-tick ordering.
    paged.sort((a, b) => {
      const tickDiff = b.tick - a.tick;
      if (tickDiff !== 0) return tickDiff;

      const temporal = compareTimelineMetadata(b.metadata, a.metadata);
      if (temporal !== 0) return temporal;

      return b.seq - a.seq;
    });

    json(res, { events: paged, total, limit, offset, eventCount: run.eventCount });
  }));

  router.get("/api/world", withRun(async ({ engine }, _req, res) => {
    const ctx = engine.getContext();
    const statuses = engine.getAgentStatuses();
    const agentCount = Object.keys(statuses).length;
    const activeCount = Object.values(statuses).filter((s) => s === "running" || s === "idle").length;

    json(res, {
      worldId: ctx.worldId,
      status: engine.getStatus(),
      tick: ctx.tickCount,
      startedAt: ctx.startedAt.toISOString(),
      agents: { total: agentCount, active: activeCount },
      eventCount: engine.getEventLog().length,
      tuning: {
        defaultActiveTickRatio: engine.getConfig().defaultActiveTickRatio ?? 1,
        controlSamplingRate: engine.getConfig().controlSamplingRate ?? 1,
        enableResponseCache: engine.getConfig().enableResponseCache ?? false,
        responseCacheTtl: engine.getConfig().responseCacheTtl ?? 5,
      },
    });
  }));

  router.get("/api/tuning/agents", withRun(async ({ engine }, _req, res) => {
    const alerts = engine.getConfig().observability?.alerts;
    const agents = Object.keys(engine.getAgentStatuses()).map((agentId) => {
      const usage = engine.getTokenUsage(agentId);
      const avgLatencyMs = averageLatencyMs(usage);
      const warnings: string[] = [];
      if (alerts?.maxAvgLatencyMs != null && avgLatencyMs > alerts.maxAvgLatencyMs) {
        warnings.push("latency_outlier");
      }
      if (alerts?.maxLifetimeTokens != null && (usage?.lifetimeTokens ?? 0) > alerts.maxLifetimeTokens) {
        warnings.push("token_outlier");
      }
      return {
        agentId,
        usage: usage ?? null,
        avgLatencyMs,
        warnings,
        recommendations: [
          "consider_light_llm_tier",
          "tighten_token_budget",
          "increase_cooldown_or_reduce_active_ratio",
          "reduce_control_sampling_rate_if_safe",
        ],
      };
    });
    json(res, { agents });
  }));
}
