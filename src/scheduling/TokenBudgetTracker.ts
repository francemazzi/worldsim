import type { TokenBudget, TokenUsage } from "../types/ScheduleTypes.js";

export interface TokenBudgetResult {
  allowed: boolean;
  policy: "pause" | "degrade" | "stop";
  reason?: string | undefined;
}

export interface RequestOrigin {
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

  /**
   * Records one request of an agent. A cached answer uses no tokens. Without
   * `tokens` the usage is counted as unknown.
   */
  record(
    agentId: string,
    tokens: { inputTokens: number; outputTokens: number } | undefined,
    latencyMs: number = 0,
    { model = "unknown", cached = false }: RequestOrigin = {},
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
    const usage = this.usage.get(agentId);

    if (!usage) {
      return { allowed: true, policy };
    }

    if (budget.perTick != null && usage.tickTokens >= budget.perTick) {
      return { allowed: false, policy, reason: `Tick budget exceeded: ${usage.tickTokens}/${budget.perTick}` };
    }

    if (budget.perHour != null && usage.hourTokens >= budget.perHour) {
      return { allowed: false, policy, reason: `Hour budget exceeded: ${usage.hourTokens}/${budget.perHour}` };
    }

    if (budget.lifetime != null && usage.lifetimeTokens >= budget.lifetime) {
      return { allowed: false, policy, reason: `Lifetime budget exceeded: ${usage.lifetimeTokens}/${budget.lifetime}` };
    }

    return { allowed: true, policy };
  }

  /**
   * Resets per-tick token counter. Called at the start of each tick.
   */
  resetTick(agentId: string, currentTick: number): void {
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
  resetAllTicks(currentTick: number, hourPeriod: number = 60): void {
    for (const usage of this.usage.values()) {
      usage.tickTokens = 0;
      usage.tickRequests = 0;
      usage.lastResetTick = currentTick;

      if (currentTick - usage.lastHourResetTick >= hourPeriod) {
        usage.hourTokens = 0;
        usage.hourRequests = 0;
        usage.lastHourResetTick = currentTick;
      }
    }
  }

  getUsage(agentId: string): TokenUsage | undefined {
    return this.usage.get(agentId);
  }

  clear(): void {
    this.usage.clear();
  }
}
