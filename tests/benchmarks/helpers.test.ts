import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BenchmarkLLMAdapter,
  createBenchEngine,
  measureOfflineRun,
} from "../../benchmarks/helpers.js";

describe("synthetic benchmark", () => {
  afterEach(() => vi.restoreAllMocks());

  it("calls the instrumented model once per active agent and tick, without network", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { engine, llm } = createBenchEngine({ agents: 6, ticks: 4, maxConcurrent: 3, llmDelayMs: 1 });

    const run = await measureOfflineRun(engine);

    expect(llm.callCount).toBe(24);
    expect(llm.maxConcurrent).toBe(3);
    expect(run.tickTimesMs).toHaveLength(4);
    expect(run.tickTimesMs.every((ms) => ms > 0)).toBe(true);
  });

  it("fails when the model fails instead of reporting a fast run", async () => {
    vi.spyOn(BenchmarkLLMAdapter.prototype, "chat").mockRejectedValue(new Error("model down"));
    const { engine } = createBenchEngine({ agents: 2, ticks: 2 });

    await expect(measureOfflineRun(engine)).rejects.toThrow(/agent "agent-0" failed: model down/);
  });
});
