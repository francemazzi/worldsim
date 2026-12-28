import type { TokenPriceConfig } from "../types/PrivacyTypes.js";
import type { ModelUsage, TokenUsage } from "../types/ScheduleTypes.js";

/** `getTokenUsage()` key of calls that belong to no agent: rules, summaries, consolidation. */
export const WORLD_USAGE_ID = "$world";

export interface UsageCost {
  amount: number;
  /** Some tokens or prices are unknown, so the real cost is higher. */
  incomplete: boolean;
}

export function averageLatencyMs(usage: TokenUsage | undefined): number {
  const answered = usage ? usage.lifetimeRequests - usage.cacheHits : 0;
  return answered > 0 ? Math.round((usage!.totalLatencyMs / answered) * 10) / 10 : 0;
}

export function costOf(
  byModel: Readonly<Record<string, ModelUsage>>,
  pricing: TokenPriceConfig | undefined,
): UsageCost {
  let amount = 0;
  let incomplete = false;
  for (const [model, usage] of Object.entries(byModel)) {
    const price = pricing?.models?.[model] ?? pricing;
    amount += (usage.inputTokens * (price?.inputPer1k ?? 0) + usage.outputTokens * (price?.outputPer1k ?? 0)) / 1000;
    if (usage.unknownUsageRequests > 0) incomplete = true;
    if (usage.inputTokens > 0 && price?.inputPer1k == null) incomplete = true;
    if (usage.outputTokens > 0 && price?.outputPer1k == null) incomplete = true;
  }
  return { amount, incomplete };
}
