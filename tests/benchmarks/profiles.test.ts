import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { percentile } from "../../benchmarks/helpers.js";
import {
  BASE, runMock, runProfile, runReal, runRouter, SpendingGuard, SpendingLimitError, variations, type RealModel,
} from "../../benchmarks/profiles.js";
import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import { blockOutboundNetwork } from "../../scripts/lib/networkGuard.mjs";

beforeEach(() => {
  for (const method of ["log", "warn"] as const) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("percentiles", () => {
  it("match a known sample, in any order", () => {
    const sample = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect([percentile(sample, 50), percentile(sample, 95), percentile(sample, 100)]).toEqual([50, 95, 100]);
    expect([percentile([10, 20, 30], 50), percentile([10, 20, 30], 95), percentile([], 95)]).toEqual([20, 30, 0]);
  });
});

describe("router profile", () => {
  it("does not check every agent for every utterance", async () => {
    const guard = blockOutboundNetwork();
    const result = await runRouter(BASE.router).finally(() => guard.restore());
    expect(guard.blocked).toEqual([]);
    expect(result.utterances).toBe(2500);
    // 191,493 on 2026-12-28. Checking everyone would be 2.5 million. Counts do not depend on the machine.
    expect(result.evaluations).toBeLessThan(200_000);
    expect(result.evaluations).toBeGreaterThanOrEqual(result.deliveries);
    const again = await runRouter(BASE.router);
    expect([again.evaluations, again.deliveries]).toEqual([result.evaluations, result.deliveries]);
  });
});

describe("mock profile", () => {
  const small = { ...BASE.mock, agents: 20, ticks: 2, activeShare: 1 };

  it("makes one call per turn, with no network, and longer ones with tools and history", async () => {
    const base = await runMock(small);
    expect(base).toMatchObject({ turns: 40, modelCalls: 40 });
    expect((await runMock({ ...small, tools: 5 })).inputTokensPerCall).toBeGreaterThan(base.inputTokensPerCall);
    expect((await runMock({ ...small, history: 20 })).inputTokensPerCall).toBeGreaterThan(base.inputTokensPerCall);
    expect((await runMock({ ...small, activeShare: 0.2 })).turns).toBeLessThan(base.turns);
  });
});

describe("real profile", () => {
  const MODEL: RealModel = {
    baseURL: "http://model.test/v1", apiKey: "test", model: "m", maxCostUsd: 1, inputPriceUsd: 1, outputPriceUsd: 2,
  };
  const workload = { ...BASE.real, agents: 2, ticks: 3 };
  /** Each answer costs 0.0014 USD at the prices above. */
  function stubModel(content = '{"actionType":"observe","content":"ok"}', failures = 0) {
    let left = failures;
    const server = vi.fn(async () => (left-- > 0
      ? new Response("busy", { status: 503, headers: { "retry-after-ms": "1" } })
      : Response.json({
          id: "c", object: "chat.completion", created: 0, model: "m",
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }],
          usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 },
        })));
    vi.stubGlobal("fetch", server);
    return server;
  }

  it("reports usage, attempts and the cost of an accepted decision", async () => {
    stubModel(undefined, 1);
    expect(await runReal(workload, MODEL)).toMatchObject({
      stoppedBy: "end", modelCalls: 6, attempts: 7, inputTokens: 6000, outputTokens: 1200, callsWithoutUsage: 0,
      acceptedDecisions: 6, costUsd: 0.0084, costPerAcceptedDecisionUsd: 0.0014,
    });
  });

  it("does not count an unusable answer as an accepted decision", async () => {
    stubModel("I would rather not say.");
    const result = await runReal(workload, MODEL);
    expect(result).toMatchObject({ acceptedDecisions: 0, costPerAcceptedDecisionUsd: null });
    expect(result.costUsd).toBeGreaterThan(0);
  });

  it("stops before its limit, for the whole report", async () => {
    const server = stubModel();
    const limit = 0.015;
    const report = await runProfile("real", {
      real: { ...MODEL, maxCostUsd: limit },
      runs: [1, 2, 3, 4].map((i) => ({ name: `run ${i}`, workload })),
    });
    const results = report.runs.flatMap((run) => run.results) as { stoppedBy: string; costUsd: number }[];
    expect(results.at(-1)!.stoppedBy).toBe("spending limit");
    expect(results.length).toBeLessThan(4);
    expect(server.mock.calls.length * 0.0014).toBeLessThanOrEqual(limit);
  });

  it("counts a call for the most it can cost until it ends, and after a failure", async () => {
    let finish!: (response: LLMResponse) => void;
    const chat = vi.fn(() => new Promise<LLMResponse>((resolve) => { finish = resolve; }));
    // One call can cost at most 3 attempts of 300 tokens: 0.0009 USD.
    const guard = new SpendingGuard({ chat, chatWithTools: chat }, { maxCostUsd: 0.001, inputPriceUsd: 0, outputPriceUsd: 1 });
    const first = guard.chat([]);
    await expect(guard.chat([])).rejects.toThrow(SpendingLimitError);
    finish({ content: "", usage: { inputTokens: 0, outputTokens: 10 } });
    await first;
    expect(guard.spentUsd).toBeCloseTo(0.00001, 10);

    const failing = async () => { throw new Error("down"); };
    const second = new SpendingGuard({ chat: failing, chatWithTools: failing }, { maxCostUsd: 1, inputPriceUsd: 0, outputPriceUsd: 1 });
    await expect(second.chat([])).rejects.toThrow("down");
    expect(second.spentUsd).toBeCloseTo(0.0009, 10);
  });

  it("does not start without a limit", async () => {
    await expect(runProfile("real")).rejects.toThrow("spending limit");
    const { stderr, status } = spawnSync("npx", ["tsx", "benchmarks/run.ts", "real", "--input-price=1", "--output-price=1"], {
      encoding: "utf8", env: { ...process.env, OPENAI_API_KEY: "test" },
    });
    expect(status).toBe(1);
    expect(stderr).toContain("set --max-cost");
  });
});

describe("a report", () => {
  it.each(["router", "mock"] as const)("of the %s profile says what was measured, and where", async (profile) => {
    const workload = { ...BASE[profile], agents: 10, ticks: 1 };
    const report = await runProfile(profile, { repeats: 2, runs: [{ name: "tiny", workload }] });
    expect(report).toMatchObject({
      profile,
      measures: expect.stringContaining("model"),
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
      hardware: { cpu: expect.any(String), cores: expect.any(Number), node: process.version },
      configuration: { repeats: 2 },
      runs: [{ name: "tiny", workload }],
    });
    expect(report.runs[0]!.results).toHaveLength(2);
  });

  it("changes one thing at a time", () => {
    for (const profile of ["router", "mock", "real"] as const) {
      for (const { name, workload } of variations(profile)) {
        const changed = Object.entries(workload).filter(([key, value]) => value !== BASE[profile][key as "agents"]);
        expect(changed.length, `${profile}: ${name}`).toBe(name === "base" ? 0 : 1);
      }
    }
  });
});
