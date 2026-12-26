import { describe, expect, it } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMAdapter, LLMResponse } from "../../src/llm/LLMAdapter.js";
import type { AgentMessage } from "../../src/types/AgentTypes.js";
import type { LLMConfig } from "../../src/types/WorldTypes.js";

class CountingAdapter implements LLMAdapter {
  readonly prompts: string[] = [];

  constructor(readonly config: LLMConfig) {}

  async chat(messages: AgentMessage[]): Promise<LLMResponse> {
    this.prompts.push(messages.map((m) => m.content).join("\n"));
    return { content: '{"actionType":"observe","content":"ok"}' };
  }

  async chatWithTools(messages: AgentMessage[]): Promise<LLMResponse> {
    return this.chat(messages);
  }
}

describe("WorldConfig.adapterFactory", () => {
  it("supplies the adapter that persons and control agents call", async () => {
    const adapters: CountingAdapter[] = [];
    const engine = new WorldEngine({
      worldId: "injected",
      maxTicks: 3,
      llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
      adapterFactory: (config) => {
        const adapter = new CountingAdapter(config);
        adapters.push(adapter);
        return adapter;
      },
    });
    engine.addAgent({ id: "gov", role: "control", name: "Gov" });
    engine.addAgent({ id: "p1", role: "person", name: "P1", iterationsPerTick: 1 });
    engine.addAgent({ id: "p2", role: "person", name: "P2", iterationsPerTick: 1, llm: { model: "own" } });
    await engine.start();

    const calls = Object.fromEntries(adapters.map((a) => [a.config.model, a.prompts.length]));
    // world: 1 bootstrap call of the control agent + p1 on 3 ticks. "observe" needs no evaluation.
    expect(calls).toEqual({ world: 4, own: 3 });
    expect(engine.getEventLog().filter((e) => e.type === "agent:error")).toEqual([]);
  });
});
