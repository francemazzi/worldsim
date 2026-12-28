import { describe, it, expect, vi } from "vitest";
import { TrackingLLMAdapter } from "../../src/llm/TrackingLLMAdapter.js";
import { LLMAdapterPool } from "../../src/llm/LLMAdapterPool.js";
import { ResponseCache } from "../../src/llm/ResponseCache.js";
import { TokenBudgetExceededError, TokenBudgetTracker } from "../../src/scheduling/TokenBudgetTracker.js";
import type { LLMAdapter, LLMResponse } from "../../src/llm/LLMAdapter.js";

function makeMockLLM(response: LLMResponse): LLMAdapter {
  return {
    chat: vi.fn().mockResolvedValue(response),
    chatWithTools: vi.fn().mockResolvedValue(response),
  };
}

describe("TrackingLLMAdapter", () => {
  it("records token usage from chat()", async () => {
    const tracker = new TokenBudgetTracker();
    const inner = makeMockLLM({
      content: "hello",
      usage: { inputTokens: 10, outputTokens: 20 },
    });
    const adapter = new TrackingLLMAdapter(inner, "agent-1", tracker);

    await adapter.chat([{ role: "user", content: "hi" }]);

    const usage = tracker.getUsage("agent-1");
    expect(usage).toBeDefined();
    expect(usage!.tickTokens).toBe(30);
    expect(usage!.lifetimeTokens).toBe(30);
    expect(usage!.lifetimeRequests).toBe(1);
  });

  it("records token usage from chatWithTools()", async () => {
    const tracker = new TokenBudgetTracker();
    const inner = makeMockLLM({
      content: "result",
      usage: { inputTokens: 50, outputTokens: 100 },
    });
    const adapter = new TrackingLLMAdapter(inner, "agent-2", tracker);

    await adapter.chatWithTools([{ role: "user", content: "call tool" }], []);

    const usage = tracker.getUsage("agent-2");
    expect(usage).toBeDefined();
    expect(usage!.tickTokens).toBe(150);
    expect(usage!.lifetimeRequests).toBe(1);
  });

  it("accumulates usage across multiple calls", async () => {
    const tracker = new TokenBudgetTracker();
    const inner = makeMockLLM({
      content: "ok",
      usage: { inputTokens: 5, outputTokens: 5 },
    });
    const adapter = new TrackingLLMAdapter(inner, "agent-3", tracker);

    await adapter.chat([{ role: "user", content: "a" }]);
    await adapter.chat([{ role: "user", content: "b" }]);

    const usage = tracker.getUsage("agent-3");
    expect(usage!.tickTokens).toBe(20);
    expect(usage!.lifetimeTokens).toBe(20);
    expect(usage!.lifetimeRequests).toBe(2);
  });

  it("records latency even when usage is undefined", async () => {
    const tracker = new TokenBudgetTracker();
    const inner = makeMockLLM({ content: "no usage" });
    const adapter = new TrackingLLMAdapter(inner, "agent-4", tracker);

    await adapter.chat([{ role: "user", content: "hi" }]);

    const usage = tracker.getUsage("agent-4");
    expect(usage).toBeDefined();
    expect(usage!.tickTokens).toBe(0);
    expect(usage!.lifetimeRequests).toBe(1);
  });

  it("delegates to inner adapter", async () => {
    const tracker = new TokenBudgetTracker();
    const inner = makeMockLLM({ content: "response" });
    const adapter = new TrackingLLMAdapter(inner, "agent-5", tracker);

    const result = await adapter.chat([{ role: "user", content: "hi" }]);

    expect(result.content).toBe("response");
    expect(inner.chat).toHaveBeenCalledOnce();
  });

  describe("with a budget", () => {
    const hello = [{ role: "user" as const, content: "x".repeat(400) }]; // about 100 tokens

    it("asks for a shorter answer when little is left, and then for none", async () => {
      const tracker = new TokenBudgetTracker();
      const inner = makeMockLLM({ content: "ok", usage: { inputTokens: 100, outputTokens: 50 } });
      const adapter = new TrackingLLMAdapter(inner, "a", tracker, { maxTokens: 200, budget: { lifetime: 400 } });
      await adapter.chat(hello, { temperature: 0.5 });
      await adapter.chat(hello, { temperature: 0.5 });
      expect(vi.mocked(inner.chat).mock.calls.map(([, options]) => options)).toEqual([
        { temperature: 0.5 },
        { temperature: 0.5, maxTokens: 150 },
      ]);
      await expect(adapter.chat(hello)).rejects.toThrow(TokenBudgetExceededError);
      expect(inner.chat).toHaveBeenCalledTimes(2);
    });

    it("gives the tokens back when a request fails", async () => {
      const tracker = new TokenBudgetTracker();
      const inner = makeMockLLM({ content: "ok" });
      vi.mocked(inner.chat).mockRejectedValueOnce(new Error("down"));
      const adapter = new TrackingLLMAdapter(inner, "a", tracker, { maxTokens: 200, budget: { lifetime: 300 } });
      await expect(adapter.chat(hello)).rejects.toThrow("down");
      await expect(adapter.chat(hello)).resolves.toMatchObject({ content: "ok" });
    });
  });

  describe("over the real cache", () => {
    const hello = [{ role: "user" as const, content: "hi" }];
    const used = { content: "hello", usage: { inputTokens: 80, outputTokens: 20 } };

    it("counts a repeated request once at the provider and twice for the agent", async () => {
      const tracker = new TokenBudgetTracker();
      const inner = makeMockLLM(used);
      const adapter = new TrackingLLMAdapter(new ResponseCache(inner), "a", tracker, { model: "m" });
      await adapter.chat(hello);
      await adapter.chat(hello);
      expect(inner.chat).toHaveBeenCalledTimes(1);
      expect(tracker.getUsage("a")).toMatchObject({
        lifetimeRequests: 2,
        cacheHits: 1,
        lifetimeTokens: 100,
        byModel: { m: { requests: 1, inputTokens: 80, outputTokens: 20, unknownUsageRequests: 0 } },
      });
      expect(tracker.canProceed("a", { lifetime: 150 }).allowed).toBe(true);
    });

    it("gives each replica its own physical calls", async () => {
      const inner = makeMockLLM(used);
      const llm = { baseURL: "http://unused", apiKey: "test", model: "m" };
      const replica = (cache: boolean) => new LLMAdapterPool(llm, undefined, cache, 5, () => inner)
        .getAdapter({ id: "a", role: "person", name: "A" });
      await replica(false).chat(hello);
      await replica(false).chat(hello);
      expect(inner.chat).toHaveBeenCalledTimes(2);
      // A cache belongs to one world, so it does not make replicas alike either.
      await replica(true).chat(hello);
      await replica(true).chat(hello);
      expect(inner.chat).toHaveBeenCalledTimes(4);
    });
  });
});
