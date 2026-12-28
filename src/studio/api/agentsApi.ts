import { averageLatencyMs } from "../../llm/usage.js";
import type { StudioRouter } from "../StudioRouter.js";
import { json } from "../StudioRouter.js";
import type { WithRun } from "../withRun.js";

export function registerAgentsApi(router: StudioRouter, withRun: WithRun): void {
  router.get("/api/agents", withRun(async ({ engine }, _req, res) => {
    const statuses = engine.getAgentStatuses();
    const agents = Object.entries(statuses).map(([id, status]) => {
      const agent = engine.getAgent(id);
      return {
        id,
        status,
        name: agent?.getProfile()?.name ?? id,
        role: agent?.role ?? "person",
        profile: agent?.getProfile() ?? null,
        state: agent?.getInternalState() ?? null,
      };
    });

    json(res, { agents });
  }));

  router.get("/api/agents/:id", withRun(async ({ engine }, _req, res, params) => {
    const agentId = params.id;
    if (!agentId) {
      json(res, { error: "Missing agent id" }, 400);
      return;
    }
    const agent = engine.getAgent(agentId);
    if (!agent) {
      json(res, { error: "Agent not found" }, 404);
      return;
    }

    json(res, {
      id: agent.id,
      role: agent.role,
      status: agent.status,
      isActive: agent.isActive,
      profile: agent.getProfile() ?? null,
      state: agent.getInternalState(),
      tokenUsage: engine.getTokenUsage(agent.id) ?? null,
    });
  }));

  router.get("/api/agents/:id/observability", withRun(async ({ engine, stores }, _req, res, params) => {
    const agentId = params.id;
    if (!agentId) {
      json(res, { error: "Missing agent id" }, 400);
      return;
    }
    const agent = engine.getAgent(agentId);
    if (!agent) {
      json(res, { error: "Agent not found" }, 404);
      return;
    }
    const worldId = engine.getContext().worldId;
    const tokenUsage = engine.getTokenUsage(agentId) ?? null;
    const avgLatencyMs = averageLatencyMs(tokenUsage ?? undefined);

    let storage: unknown = null;
    if (stores.persistenceStore?.estimateAgentStorageUsage) {
      storage = await stores.persistenceStore.estimateAgentStorageUsage(agentId, worldId);
    }

    let graph: { relationships: number; averageStrength: number } | null = null;
    if (stores.graphStore) {
      const relationships = await stores.graphStore.getRelationships({ agentId });
      const averageStrength = relationships.length > 0
        ? relationships.reduce((sum, rel) => sum + rel.strength, 0) / relationships.length
        : 0;
      graph = {
        relationships: relationships.length,
        averageStrength: Math.round(averageStrength * 1000) / 1000,
      };
    }

    json(res, {
      agentId,
      worldId,
      tokenUsage,
      latency: {
        avgMs: avgLatencyMs,
        lastMs: tokenUsage?.lastLatencyMs ?? 0,
        maxMs: tokenUsage?.maxLatencyMs ?? 0,
      },
      storage,
      graph,
    });
  }));
}
