import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LLMAdapterPool } from "../../src/llm/LLMAdapterPool.js";
import * as openAIClient from "../../src/llm/openAIClient.js";
import type { LLMConfig } from "../../src/types/WorldTypes.js";

const API_KEY = "test-secret-key";

interface Received {
  temperature: number | null;
  max_tokens: number | null;
  title: string | undefined;
}

describe("LLM settings of each agent", () => {
  let server: Server;
  let received: Received[];
  let status: number;
  let world: LLMConfig;

  beforeEach(async () => {
    received = [];
    status = 200;
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        const { temperature, max_tokens } = JSON.parse(body);
        received.push({ temperature, max_tokens, title: req.headers["x-title"] as string | undefined });
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    world = {
      baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
      apiKey: API_KEY,
      model: "m",
      temperature: 0.1,
      retryInitialDelayMs: 1,
      retryMaxDelayMs: 1,
      headers: { "X-Title": "world" },
    };
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await new Promise((resolve) => server.close(resolve));
  });

  const adapterFor = (pool: LLMAdapterPool, id: string, llm: Partial<LLMConfig>) =>
    pool.getAdapter({ id, role: "person", name: id, llm });
  const hello = [{ role: "user" as const, content: "hi" }];

  it.each([["in order", false], ["reversed", true]])("reach the provider, created %s", async (_name, reversed) => {
    const agents: [string, Partial<LLMConfig>][] = [
      ["cold", { temperature: 0, maxTokens: 10 }],
      ["hot", { temperature: 1, maxTokens: 20 }],
    ];
    const pool = new LLMAdapterPool(world);
    const adapters = new Map((reversed ? [...agents].reverse() : agents)
      .map(([id, llm]) => [id, adapterFor(pool, id, llm)]));
    await adapters.get("cold")!.chat(hello);
    await adapters.get("hot")!.chat(hello);
    expect(received).toEqual([
      { temperature: 0, max_tokens: 10, title: "world" },
      { temperature: 1, max_tokens: 20, title: "world" },
    ]);
  });

  it("include the number of retries, which is exact", async () => {
    status = 503;
    const pool = new LLMAdapterPool(world);
    await expect(adapterFor(pool, "none", { maxRetries: 0 }).chat(hello)).rejects.toThrow();
    expect(received).toHaveLength(1);
    await expect(adapterFor(pool, "two", { maxRetries: 2 }).chat(hello)).rejects.toThrow();
    expect(received).toHaveLength(1 + 3);
  });

  it("retry when the connection fails", async () => {
    let attempts = 0;
    server.on("connection", (socket) => {
      if (++attempts === 1) socket.destroy();
    });
    const pool = new LLMAdapterPool(world);
    await expect(adapterFor(pool, "a", { maxRetries: 1 }).chat(hello)).resolves.toMatchObject({ content: "ok" });
    expect(attempts).toBe(2);
  });

  it("do not send the world's headers to another endpoint", async () => {
    const pool = new LLMAdapterPool({ ...world, baseURL: "http://127.0.0.1:1/v1" });
    await adapterFor(pool, "a", { baseURL: world.baseURL }).chat(hello);
    expect(received[0]!.title).toBeUndefined();
  });

  it("share one client per endpoint and credential", () => {
    const createClient = vi.spyOn(openAIClient, "createOpenAIClient");
    const pool = new LLMAdapterPool(world);
    pool.getWorldAdapter();
    adapterFor(pool, "a", { temperature: 0.5 });
    adapterFor(pool, "b", { model: "other" });
    expect(createClient).toHaveBeenCalledTimes(1);
    adapterFor(pool, "c", { apiKey: "another-key" });
    expect(createClient).toHaveBeenCalledTimes(2);
  });

  it("keep the API key out of logs", () => {
    const pool = new LLMAdapterPool(world, undefined, true);
    adapterFor(pool, "a", { temperature: 0.5 });
    pool.getWorldAdapter();
    expect(JSON.stringify(pool)).not.toContain(API_KEY);
    expect(inspect(pool, { depth: 10, showHidden: true })).not.toContain(API_KEY);
  });
});
