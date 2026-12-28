import { describe, it, expect, beforeEach } from "vitest";
import { TokenBudgetExceededError, TokenBudgetTracker } from "../../src/scheduling/TokenBudgetTracker.js";

describe("TokenBudgetTracker", () => {
  let tracker: TokenBudgetTracker;

  beforeEach(() => {
    tracker = new TokenBudgetTracker();
  });

  it("allows when no budget is set", () => {
    tracker.record("a", { inputTokens: 1000, outputTokens: 500 });
    expect(tracker.canProceed("a", undefined)).toEqual({ allowed: true, policy: "pause" });
  });

  it("allows when under budget", () => {
    tracker.record("a", { inputTokens: 100, outputTokens: 50 });
    const result = tracker.canProceed("a", { perTick: 200 });
    expect(result.allowed).toBe(true);
  });

  describe("perTick budget", () => {
    it("blocks when tick budget exceeded", () => {
      tracker.record("a", { inputTokens: 500, outputTokens: 600 });
      const result = tracker.canProceed("a", { perTick: 1000 });
      expect(result.allowed).toBe(false);
      expect(result.reason).toContain("Tick budget exceeded");
    });

    it("resets on new tick", () => {
      tracker.record("a", { inputTokens: 500, outputTokens: 600 });
      tracker.resetTick("a", 2);
      const result = tracker.canProceed("a", { perTick: 1000 });
      expect(result.allowed).toBe(true);
    });
  });

  describe("perHour budget", () => {
    it("blocks when hour budget exceeded", () => {
      tracker.record("a", { inputTokens: 3000, outputTokens: 3000 });
      const result = tracker.canProceed("a", { perHour: 5000 });
      expect(result.allowed).toBe(false);
      expect(result.reason).toContain("Hour budget exceeded");
    });

    it("resets on hour rollover", () => {
      tracker.record("a", { inputTokens: 3000, outputTokens: 3000 });
      tracker.resetHour("a", 60);
      const result = tracker.canProceed("a", { perHour: 5000 });
      expect(result.allowed).toBe(true);
    });
  });

  describe("lifetime budget", () => {
    it("blocks when lifetime budget exceeded", () => {
      tracker.record("a", { inputTokens: 500000, outputTokens: 600000 });
      const result = tracker.canProceed("a", { lifetime: 1000000 });
      expect(result.allowed).toBe(false);
    });

    it("lifetime tokens persist across resets", () => {
      tracker.record("a", { inputTokens: 500, outputTokens: 500 });
      tracker.resetTick("a", 1);
      tracker.resetHour("a", 60);
      const usage = tracker.getUsage("a");
      expect(usage?.lifetimeTokens).toBe(1000);
    });
  });

  describe("policy", () => {
    it("returns configured policy on budget exceeded", () => {
      tracker.record("a", { inputTokens: 1000, outputTokens: 1000 });
      const result = tracker.canProceed("a", { perTick: 100, policy: "stop" });
      expect(result.policy).toBe("stop");
    });

    it("defaults to pause policy", () => {
      tracker.record("a", { inputTokens: 1000, outputTokens: 1000 });
      const result = tracker.canProceed("a", { perTick: 100 });
      expect(result.policy).toBe("pause");
    });
  });

  describe("resetAllTicks", () => {
    it("resets tick counters for all agents", () => {
      tracker.record("a", { inputTokens: 500, outputTokens: 500 });
      tracker.record("b", { inputTokens: 300, outputTokens: 300 });
      tracker.resetAllTicks(1);
      expect(tracker.getUsage("a")?.tickTokens).toBe(0);
      expect(tracker.getUsage("b")?.tickTokens).toBe(0);
    });

    it("resets hour when period elapsed", () => {
      tracker.record("a", { inputTokens: 500, outputTokens: 500 });
      tracker.resetAllTicks(60, 60); // hourPeriod=60, currentTick=60
      expect(tracker.getUsage("a")?.hourTokens).toBe(0);
    });
  });

  describe("reservations", () => {
    const budget = { perTick: 1000 };

    it("never let requests in flight exceed the limit together", () => {
      const tracker = new TokenBudgetTracker();
      const first = tracker.reserve("a", budget, 300, 300);
      tracker.reserve("a", budget, 100, 200);
      expect(() => tracker.reserve("a", budget, 100, 200)).toThrow(TokenBudgetExceededError);
      // The refusal came from requests in flight, so it does not end the turn.
      expect(tracker.canProceed("a", budget).allowed).toBe(true);
      first.release();
      expect(tracker.reserve("a", budget, 100, 200).maxAnswerTokens).toBeUndefined();
    });

    it("give back what a request did not use", () => {
      const tracker = new TokenBudgetTracker();
      const request = tracker.reserve("a", budget, 400, 500);
      tracker.record("a", { inputTokens: 300, outputTokens: 50 });
      request.release();
      request.release();
      expect(tracker.reserve("a", budget, 400, 250).maxAnswerTokens).toBeUndefined();
    });

    it("shorten the answer to what is left", () => {
      const tracker = new TokenBudgetTracker();
      expect(tracker.reserve("a", budget, 700, 500)).toMatchObject({ maxAnswerTokens: 300, tokens: 1000 });
      expect(tracker.reserve("b", { lifetime: 1_000_000 }, 700).maxAnswerTokens).toBeUndefined();
    });

    it("remember a limit that is too close until it renews", () => {
      const tracker = new TokenBudgetTracker();
      const hourly = { perHour: 1000 };
      tracker.record("a", { inputTokens: 900, outputTokens: 0 });
      expect(() => tracker.reserve("a", hourly, 200)).toThrow("hour limit (900/1000 used)");
      expect(tracker.canProceed("a", hourly)).toMatchObject({ allowed: false, limit: "hour" });
      tracker.resetAllTicks(59);
      expect(tracker.canProceed("a", hourly).allowed).toBe(false);
      tracker.resetAllTicks(60);
      expect(tracker.canProceed("a", hourly).allowed).toBe(true);
    });

    it("count the estimate when the provider does not report usage", () => {
      const tracker = new TokenBudgetTracker();
      tracker.record("a", undefined, 0, { estimatedTokens: 1000 });
      expect(tracker.canProceed("a", budget).allowed).toBe(false);
      expect(tracker.getUsage("a")!.lifetimeTokens).toBe(0);
    });
  });

  it("degrades before the limit, only with that policy", () => {
    const tracker = new TokenBudgetTracker();
    tracker.record("a", { inputTokens: 790, outputTokens: 0 });
    const budget = { perHour: 1000, policy: "degrade" as const };
    expect(tracker.isDegraded("a", budget)).toBe(false);
    expect(tracker.isDegraded("a", { ...budget, degradeAt: 0.5 })).toBe(true);
    tracker.record("a", { inputTokens: 10, outputTokens: 0 });
    expect(tracker.isDegraded("a", budget)).toBe(true);
    expect(tracker.canProceed("a", budget).allowed).toBe(true);
    expect(tracker.isDegraded("a", { perHour: 1000 })).toBe(false);
  });
});
