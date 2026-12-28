import type { WorldContext } from "../types/WorldTypes.js";

export function createWorldContext(worldId: string, runId: string): WorldContext {
  return {
    worldId,
    runId,
    tickCount: 0,
    startedAt: new Date(),
    metadata: {},
  };
}
