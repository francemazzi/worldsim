import type { TokenBudget, TokenUsage } from "../types/ScheduleTypes.js";

type BudgetLimit = "tick" | "hour" | "lifetime";

export interface TokenBudgetResult {
  allowed: boolean;
  policy: "pause" | "degrade" | "stop";
  /** The limit that is reached. */
  limit?: BudgetLimit | undefined;
  reason?: string | undefined;
}

/** Tokens set aside for a request in flight. */
export interface TokenReservation {
  /** The longest answer that fits, when it is shorter than the one asked for. */
  maxAnswerTokens?: number | undefined;
  /** Input and expected answer. */
  tokens: number;
  release(): void;
}

/** The request was not sent, because it could take the agent beyond its budget. */
export class TokenBudgetExceededError extends Error {
  override name = "TokenBudgetExceededError";
}

/** Counted for an answer when the request does not limit its length. */
const EXPECTED_ANSWER_TOKENS = 1_000;
/** Models refuse a limit above their own, so a larger one is never set for them. */
const LARGEST_IMPOSED_LIMIT = 4_096;
/** With less room than this, an answer would be cut before it says anything. */
const SMALLEST_ANSWER_TOKENS = 16;
const DEFAULT_DEGRADE_AT = 0.8;

/** What counts against a budget: the usage, or its estimate when the provider does not report it. */
interface Spending {
  tick: number;
  hour: number;
  lifetime: number;
  /** Requests in flight. */
  reserved: number;
  /** Limits too close to send another request. */
  exhausted: Set<BudgetLimit>;
}

export interface RequestOrigin {
  /** Counted against the budget when the usage is unknown. */
  estimatedTokens?: number | undefined;
  model?: string | undefined;
  cached?: boolean | undefined;
}

function createUsage(): TokenUsage {
  return {
    tickTokens: 0,
    hourTokens: 0,
    lifetimeTokens: 0,
    tickRequests: 0,
    hourRequests: 0,
    lifetimeRequests: 0,
    cacheHits: 0,
    byModel: {},
    totalLatencyMs: 0,
    lastLatencyMs: 0,
    maxLatencyMs: 0,
    lastResetTick: 0,
    lastHourResetTick: 0,
  };
}

export class TokenBudgetTracker {
  private usage: Map<string, TokenUsage> = new Map();
  private spending: Map<string, Spending> = new Map();

  /** @param tickMinutes How many minutes pass in the world during a tick. */
  constructor(private readonly tickMinutes = 1) {}

  /**
   * Records one request of an agent. A cached answer uses no tokens. Without
   * `tokens` the usage is counted as unknown.
   */
  record(
    agentId: string,
    tokens: { inputTokens: number; outputTokens: number } | undefined,
    latencyMs: number = 0,
    { model = "unknown", cached = false, estimatedTokens = 0 }: RequestOrigin = {},
  ): void {
    const usage = this.usage.get(agentId) ?? createUsage();
    this.usage.set(agentId, usage);

    usage.tickRequests += 1;
    usage.hourRequests += 1;
    usage.lifetimeRequests += 1;
    if (cached) {
      usage.cacheHits += 1;
      return;
    }

    const total = tokens ? tokens.inputTokens + tokens.outputTokens : 0;
    usage.tickTokens += total;
    usage.hourTokens += total;
    usage.lifetimeTokens += total;
    const spending = this.spendingOf(agentId);
    const spent = tokens ? total : estimatedTokens;
    spending.tick += spent;
    spending.hour += spent;
    spending.lifetime += spent;
    usage.totalLatencyMs += latencyMs;
    usage.lastLatencyMs = latencyMs;
    usage.maxLatencyMs = Math.max(usage.maxLatencyMs, latencyMs);

    const ofModel = (usage.byModel[model] ??= {
      inputTokens: 0, outputTokens: 0, requests: 0, unknownUsageRequests: 0,
    });
    ofModel.requests += 1;
    if (tokens) {
      ofModel.inputTokens += tokens.inputTokens;
      ofModel.outputTokens += tokens.outputTokens;
    } else {
      ofModel.unknownUsageRequests += 1;
    }
  }

  /**
   * Checks whether an agent can proceed given its token budget.
   */
  canProceed(agentId: string, budget: TokenBudget | undefined): TokenBudgetResult {
    if (!budget) {
      return { allowed: true, policy: "pause" };
    }

    const policy = budget.policy ?? "pause";
    const spending = this.spending.get(agentId);
    if (!spending) return { allowed: true, policy };

    for (const [limit, max] of limitsOf(budget)) {
      if (spending[limit] >= max || spending.exhausted.has(limit)) {
        const name = limit[0]!.toUpperCase() + limit.slice(1);
        return { allowed: false, policy, limit, reason: `${name} budget exceeded: ${spending[limit]}/${max}` };
      }
    }
    return { allowed: true, policy };
  }

  /** With the `degrade` policy: the agent goes on, but with less context, to stay under the limit. */
  isDegraded(agentId: string, budget: TokenBudget | undefined): boolean {
    const spending = this.spending.get(agentId);
    if (!spending || budget?.policy !== "degrade") return false;
    const threshold = budget.degradeAt ?? DEFAULT_DEGRADE_AT;
    return limitsOf(budget).some(([limit, max]) => spending[limit] >= max * threshold);
  }

  /**
   * Sets tokens aside for a request before it is sent, so that requests in
   * flight cannot exceed the budget together. Throws
   * {@link TokenBudgetExceededError} when it does not fit. Record the usage,
   * then release the reservation, also when the request fails.
   */
  reserve(
    agentId: string,
    budget: TokenBudget,
    inputTokens: number,
    maxAnswerTokens?: number,
  ): TokenReservation {
    const spending = this.spendingOf(agentId);
    let room = Infinity;
    for (const [limit, max] of limitsOf(budget)) {
      const left = max - spending[limit] - inputTokens;
      if (left - spending.reserved < SMALLEST_ANSWER_TOKENS) {
        // Requests in flight may give tokens back. What is spent is spent until the limit renews.
        if (left < SMALLEST_ANSWER_TOKENS) spending.exhausted.add(limit);
        throw new TokenBudgetExceededError(
          `Token budget of "${agentId}": a request of about ${inputTokens} tokens does not fit in the ${limit} limit (${spending[limit]}/${max} used)`,
        );
      }
      room = Math.min(room, left - spending.reserved);
    }

    const tokens = inputTokens + Math.min(room, maxAnswerTokens ?? EXPECTED_ANSWER_TOKENS);
    spending.reserved += tokens;
    let released = false;
    return {
      tokens,
      ...(room < (maxAnswerTokens ?? LARGEST_IMPOSED_LIMIT) ? { maxAnswerTokens: room } : {}),
      release: () => {
        if (!released) spending.reserved -= tokens;
        released = true;
      },
    };
  }

  /**
   * Resets per-tick token counter. Called at the start of each tick.
   */
  resetTick(agentId: string, currentTick: number): void {
    this.renew(agentId, "tick");
    const usage = this.usage.get(agentId);
    if (usage) {
      usage.tickTokens = 0;
      usage.tickRequests = 0;
      usage.lastResetTick = currentTick;
    }
  }

  /**
   * Resets per-hour token counter. Called when simulated hour rolls over.
   */
  resetHour(agentId: string, currentTick: number): void {
    this.renew(agentId, "hour");
    const usage = this.usage.get(agentId);
    if (usage) {
      usage.hourTokens = 0;
      usage.hourRequests = 0;
      usage.lastHourResetTick = currentTick;
    }
  }

  /**
   * Resets all counters for all agents at tick boundary.
   */
  resetAllTicks(currentTick: number, hourPeriod: number = 60 / this.tickMinutes): void {
    for (const [agentId, usage] of this.usage) {
      this.resetTick(agentId, currentTick);
      if (currentTick - usage.lastHourResetTick >= hourPeriod) this.resetHour(agentId, currentTick);
    }
    // A request that was refused before the first one leaves no usage.
    for (const agentId of this.spending.keys()) {
      if (!this.usage.has(agentId)) this.renew(agentId, "tick");
    }
  }

  getUsage(agentId: string): TokenUsage | undefined {
    return this.usage.get(agentId);
  }

  clear(): void {
    this.usage.clear();
    this.spending.clear();
  }

  private spendingOf(agentId: string): Spending {
    let spending = this.spending.get(agentId);
    if (!spending) {
      spending = { tick: 0, hour: 0, lifetime: 0, reserved: 0, exhausted: new Set() };
      this.spending.set(agentId, spending);
    }
    return spending;
  }

  private renew(agentId: string, limit: "tick" | "hour"): void {
    const spending = this.spending.get(agentId);
    if (!spending) return;
    spending[limit] = 0;
    spending.exhausted.delete(limit);
  }
}

function limitsOf(budget: TokenBudget): Array<[BudgetLimit, number]> {
  const limits: Array<[BudgetLimit, number | undefined]> = [
    ["tick", budget.perTick],
    ["hour", budget.perHour],
    ["lifetime", budget.lifetime],
  ];
  return limits.filter((entry): entry is [BudgetLimit, number] => entry[1] != null);
}
