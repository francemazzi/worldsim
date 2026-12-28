import type { WorldContext } from "../types/WorldTypes.js";

export function createWorldContext(worldId: string, runId: string, startedAt = new Date()): WorldContext {
  return {
    worldId,
    runId,
    tickCount: 0,
    startedAt,
    metadata: {},
  };
}
