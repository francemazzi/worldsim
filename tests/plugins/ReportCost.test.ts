import { describe, expect, it } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import { reportGeneratorPlugin } from "../../src/plugins/built-in/ReportGeneratorPlugin.js";
import type { WorldSimPlugin } from "../../src/types/PluginTypes.js";
import { InMemoryMemoryStore } from "../helpers/InMemoryMemoryStore.js";
import { InMemoryPersistenceStore } from "../helpers/InMemoryPersistenceStore.js";
import type { LLMConfig, WorldConfig } from "../../src/types/WorldTypes.js";
import type { TokenPriceConfig } from "../../src/types/PrivacyTypes.js";

async function report(
  usageOf: (model: string) => LLMResponse["usage"],
  pricing?: TokenPriceConfig,
  config: Partial<WorldConfig> = {},
  plugin?: (engine: WorldEngine) => WorldSimPlugin,
) {
  const engine = new WorldEngine({
    ...config,
    maxTicks: 2,
    llm: { baseURL: "http://unused", apiKey: "test", model: "large" },
    observability: { pricing },
    adapterFactory: ({ model }: LLMConfig) => {
      const chat = async (): Promise<LLMResponse> => ({
        content: '{"actionType":"observe","content":"ok"}',
        usage: usageOf(model),
      });
      return { chat, chatWithTools: chat };
    },
  });
  engine.addAgent({ id: "ada", role: "person", name: "Ada", iterationsPerTick: 1 });
  engine.addAgent({ id: "bob", role: "person", name: "Bob", iterationsPerTick: 1, llm: { model: "small" } });
  const generator = reportGeneratorPlugin({ engine });
  engine.use(generator.plugin);
  if (plugin) engine.use(plugin(engine));
  await engine.start();
  const { agents, metrics } = generator.getReport()!;
  return { metrics, cost: (id: string) => agents.find((a) => a.agentId === id)!.observability!.cost };
}

const usage = { inputTokens: 1000, outputTokens: 200 };
const prices = {
  currency: "EUR",
  models: {
    large: { inputPer1k: 0.01, outputPer1k: 0.03 },
    small: { inputPer1k: 0.001, outputPer1k: 0.002 },
  },
};

describe("the cost in the report", () => {
  it("prices input and output of two models as computed by hand", async () => {
    const { metrics, cost } = await report(() => usage, prices);
    // Two requests each. large: 2 x (1 x 0.01 + 0.2 x 0.03), small: 2 x (1 x 0.001 + 0.2 x 0.002).
    expect(cost("ada")).toEqual({ estimated: 0.032, currency: "EUR", incomplete: false });
    expect(cost("bob")).toEqual({ estimated: 0.0028, currency: "EUR", incomplete: false });
    expect(metrics.estimatedCost).toEqual({ amount: 0.0348, currency: "EUR", incomplete: false });
    expect(metrics.totalTokens).toBe(4800);
    expect(metrics.llmUsage).toEqual({
      inputTokens: 4000, outputTokens: 800, physicalRequests: 4, cacheHits: 0, unknownUsageRequests: 0,
    });
  });

  it("says what is unknown instead of counting it as zero", async () => {
    const { metrics, cost } = await report((model) => (model === "small" ? undefined : usage), prices);
    expect(cost("bob")).toMatchObject({ estimated: 0, incomplete: true });
    expect(metrics.llmUsage).toMatchObject({ physicalRequests: 4, unknownUsageRequests: 2 });
    expect(metrics.estimatedCost).toMatchObject({ amount: 0.032, incomplete: true });
  });

  it("says that a model has no price", async () => {
    const { metrics } = await report(() => usage, { models: { large: prices.models.large } });
    expect(metrics.estimatedCost).toEqual({ amount: 0.032, currency: "USD", incomplete: true });
  });

  it("counts the calls of the world itself, such as the summary of old memories", async () => {
    const persistenceStore = new InMemoryPersistenceStore();
    await persistenceStore.saveMemoryEntry({
      id: "old", agentId: "ada", worldId: "w", tick: 1, type: "action",
      content: "sold two sacks of grain", timestamp: new Date("2020-01-01"),
    });
    const { metrics } = await report(() => usage, prices, {
      worldId: "w",
      memoryStore: new InMemoryMemoryStore(),
      persistenceStore,
      consolidation: { scoringStrategy: "llm", generateSummaries: false },
    }, (engine) => ({
      name: "nightly", version: "1.0.0",
      async onWorldTick(tick) {
        if (tick === 2) await engine.consolidate();
      },
    }));
    expect(metrics.llmUsage!.physicalRequests).toBe(5);
    expect(metrics.totalTokens).toBe(6000);
    expect(metrics.estimatedCost.amount).toBe(0.0508);
  });
});
