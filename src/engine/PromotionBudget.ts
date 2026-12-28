import { assertLimit } from "../scheduling/assertLimit.js";
import type { PromotionLimits } from "../types/PolicyTypes.js";

/** Counts the promotions of all agents, so that they never cost more than the world allows. */
export class PromotionBudget {
  /** The first tick in which each promoted agent is back. */
  private readonly until = new Map<string, number>();
  private granted = 0;

  constructor(private readonly limits: PromotionLimits) {
    assertLimit("promotions.maxAtOnce", limits.maxAtOnce);
    if (limits.maxTotal !== undefined) assertLimit("promotions.maxTotal", limits.maxTotal);
  }

  /** Returns why not, when there is no room. */
  take(agentId: string, tick: number, until: number): string | undefined {
    for (const [id, end] of this.until) if (end <= tick) this.until.delete(id);
    const { maxAtOnce, maxTotal = Infinity } = this.limits;
    if (this.granted >= maxTotal) return `The run has used its ${maxTotal} promotions`;
    if (this.until.size >= maxAtOnce) return `${maxAtOnce} agents are promoted already`;
    this.granted++;
    this.until.set(agentId, until);
    return undefined;
  }

  giveBack(agentId: string): void {
    this.until.delete(agentId);
  }
}
