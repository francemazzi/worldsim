import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMAdapter } from "../../src/llm/LLMAdapter.js";
import { LLMAdapterPool } from "../../src/llm/LLMAdapterPool.js";
import { OpenAICompatAdapter } from "../../src/llm/OpenAICompatAdapter.js";
import { ProviderQueue } from "../../src/llm/ProviderQueue.js";
import { OpenAIEmbeddingAdapter } from "../../src/stores/OpenAIEmbeddingAdapter.js";

const servers: Server[] = [];
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) server.close();
});

/** A provider that answers chats and embeddings, and counts what it has in hand. */
async function provider(answer: (request: number) => number = () => 200) {
  const seen = { open: 0, mostAtOnce: 0, chats: 0, evaluations: 0, embeddings: 0 };
  let requests = 0;
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      seen.mostAtOnce = Math.max(seen.mostAtOnce, ++seen.open);
      const status = answer(++requests);
      const isEmbedding = req.url!.endsWith("/embeddings");
      const evaluates = body.includes("evaluate-these");
      if (isEmbedding) seen.embeddings++;
      else if (evaluates) seen.evaluations++;
      else seen.chats++;
      setTimeout(() => {
        seen.open--;
        const usage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };
        const content = evaluates ? "[]" : '{"actionType":"speak","content":"hello"}';
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(
          isEmbedding
            ? { data: [{ index: 0, embedding: [0, 1] }], usage }
            : { choices: [{ message: { content } }], usage },
        ));
      }, 5);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { seen, baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

const llm = (baseURL: string, queue?: ProviderQueue) =>
  ({ baseURL, apiKey: "test", model: "m", queue, retryInitialDelayMs: 1 });

describe("ProviderQueue", () => {
  it("bounds persons, control agents and embeddings together", async () => {
    const { seen, baseURL } = await provider();
    vi.stubEnv("OPENAI_BASE_URL", baseURL);
    const queue = new ProviderQueue({ maxConcurrentRequests: 3 });
    const engine = new WorldEngine({ maxTicks: 2, llm: llm(baseURL, queue) });
    engine.addAgent({ id: "gov", role: "control", name: "Gov", systemPrompt: "evaluate-these" });
    for (let i = 0; i < 24; i++) {
      engine.addAgent({ id: `p${i}`, role: "person", name: `P${i}`, iterationsPerTick: 1 });
    }
    const embeddings = new OpenAIEmbeddingAdapter({ apiKey: "test", dimensions: 2, queue });
    await Promise.all([
      engine.start(),
      ...Array.from({ length: 20 }, (_, i) => embeddings.embed(`memory ${i}`)),
    ]);
    expect(seen.mostAtOnce).toBe(3);
    expect(seen.chats).toBeGreaterThanOrEqual(48);
    expect(seen.evaluations).toBeGreaterThan(0);
    expect(seen.embeddings).toBe(20);
  });

  it("gives two providers limits of their own", async () => {
    const [a, b] = [await provider(), await provider()];
    const pool = new LLMAdapterPool(llm(a.baseURL, new ProviderQueue({ maxConcurrentRequests: 1 })));
    const own = { baseURL: b.baseURL, queue: new ProviderQueue({ maxConcurrentRequests: 4 }) };
    const world = pool.getWorldAdapter();
    const agent = pool.getAdapter({ id: "x", role: "person", name: "X", llm: own });
    const hello = [{ role: "user" as const, content: "hi" }];
    await Promise.all(Array.from({ length: 8 }, () => [world.chat(hello), agent.chat(hello)]).flat());
    expect(a.seen.mostAtOnce).toBe(1);
    expect(b.seen.mostAtOnce).toBe(4);
  });

  it("makes a retry take a new place, and stops at the attempt limit", async () => {
    const queue = new ProviderQueue({ maxConcurrentRequests: 1 });
    const acquire = vi.spyOn(queue, "acquire");
    const { seen, baseURL } = await provider(() => 503);
    const adapter = new OpenAICompatAdapter({ ...llm(baseURL, queue), maxRetries: 2 });
    await expect(adapter.chat([{ role: "user", content: "hi" }])).rejects.toThrow();
    expect(seen.chats).toBe(3);
    expect(acquire).toHaveBeenCalledTimes(3);
  });

  it("goes on after a request that fails", async () => {
    const { seen, baseURL } = await provider((request) => (request === 1 ? 400 : 200));
    const adapter = new OpenAICompatAdapter(llm(baseURL, new ProviderQueue({ maxConcurrentRequests: 1 })));
    const results = await Promise.allSettled(
      Array.from({ length: 3 }, () => adapter.chat([{ role: "user", content: "hi" }])),
    );
    expect(results.map((r) => r.status)).toEqual(["rejected", "fulfilled", "fulfilled"]);
    expect(seen.mostAtOnce).toBe(1);
  });

  it("also bounds an injected adapter", async () => {
    let open = 0;
    let mostAtOnce = 0;
    const slow: LLMAdapter = {
      async chat() {
        mostAtOnce = Math.max(mostAtOnce, ++open);
        await new Promise((resolve) => setTimeout(resolve, 2));
        open--;
        return { content: "ok" };
      },
      chatWithTools: () => slow.chat([]),
    };
    const config = llm("http://unused", new ProviderQueue({ maxConcurrentRequests: 2 }));
    const adapter = new LLMAdapterPool(config, undefined, false, 5, () => slow).getWorldAdapter();
    await Promise.all(Array.from({ length: 6 }, (_, i) => (i % 2 ? adapter.chat([]) : adapter.chatWithTools([], []))));
    expect(mostAtOnce).toBe(2);
  });

  it("spreads tokens over the minutes, by what requests really used", async () => {
    vi.useFakeTimers();
    const queue = new ProviderQueue({ maxTokensPerMinute: 100 });
    const started: string[] = [];
    const request = async (name: string, estimate: number, used?: number): Promise<void> => {
      const release = await queue.acquire(estimate);
      started.push(name);
      release(used);
    };
    void request("cheaper than expected", 90, 20);
    void request("fits now", 80);
    void request("waits", 50);
    void request("does not overtake", 1);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(started).toEqual(["cheaper than expected", "fits now"]);
    void request("larger than the limit", 500);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(started.slice(2)).toEqual(["waits", "does not overtake"]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(started.at(-1)).toBe("larger than the limit");
  });

  it.each([0, -1, NaN, 1.5])("refuses a limit of %s", (value) => {
    expect(() => new ProviderQueue({ maxConcurrentRequests: value })).toThrow(RangeError);
    expect(() => new ProviderQueue({ maxTokensPerMinute: value })).toThrow(RangeError);
    expect(() => new WorldEngine({ maxConcurrentAgents: value, llm: llm("http://unused") })).toThrow("maxConcurrentAgents");
  });
});
