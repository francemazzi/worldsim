import type { StudioRouter } from "../StudioRouter.js";
import { json, readBody } from "../StudioRouter.js";
import type { MultiWorldRegistry } from "../MultiWorldRegistry.js";
import { findRun } from "../withRun.js";

export function registerVectorApi(router: StudioRouter, registry: MultiWorldRegistry): void {
  router.post("/api/search", async (req, res, _params, query) => {
    const body = (await readBody(req)) as {
      query: string;
      agentId?: string;
      topK?: number;
      worldId?: string;
      runId?: string;
    };
    const run = findRun(registry, { worldId: body.worldId ?? query.worldId, runId: body.runId ?? query.runId }, res);
    if (!run) return;
    const { vectorStore: store, embeddingAdapter: adapter } = run.stores;
    if (!store || !adapter) {
      json(res, { error: "VectorStore + EmbeddingAdapter not connected" }, 503);
      return;
    }

    if (!body.query) {
      json(res, { error: "Missing 'query' in request body" }, 400);
      return;
    }

    const embedding = await adapter.embed(body.query);
    const results = await store.search({
      agentId: body.agentId ?? "",
      embedding,
      topK: body.topK ?? 10,
    });

    json(res, {
      results: results.map((r) => ({
        content: r.entry.content,
        agentId: r.entry.agentId,
        score: r.score,
        metadata: r.entry.metadata,
        timestamp: r.entry.timestamp,
      })),
    });
  });
}
