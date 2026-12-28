/** Money, or the name of a good. Amounts are whole numbers of the smallest unit, so sums are exact. */
export const MONEY = "money";

export interface Movement {
  holder: string;
  asset: string;
  /** Positive when the holder gets it. */
  amount: number;
}

export interface Shortage {
  holder: string;
  asset: string;
  needed: number;
  held: number;
}

/** What created or used up part of an asset. Everything else only changes hands. */
export type Flow = "issued" | "produced" | "consumed";

/** Who holds what. Every change goes through {@link post}. */
export class Ledger {
  private readonly holdings = new Map<string, Map<string, number>>();
  private readonly opening = new Map<string, number>();
  private readonly flows = new Map<string, Record<Flow, number>>();

  open(holder: string, asset: string, amount: number): void {
    this.set(holder, asset, this.held(holder, asset) + amount);
    this.opening.set(asset, (this.opening.get(asset) ?? 0) + amount);
  }

  held(holder: string, asset: string): number {
    return this.holdings.get(holder)?.get(asset) ?? 0;
  }

  assetsOf(holder: string): ReadonlyMap<string, number> {
    return this.holdings.get(holder) ?? new Map();
  }

  /** What is missing for all the movements to happen, if anything is. */
  shortage(movements: readonly Movement[]): Shortage | undefined {
    for (const [holder, assets] of net(movements)) {
      for (const [asset, amount] of assets) {
        const held = this.held(holder, asset);
        if (held + amount < 0) return { holder, asset, needed: -amount, held };
      }
    }
    return undefined;
  }

  /**
   * All the movements, or none. Without a `flow` what some give is what others get. With one, the
   * difference is declared as created or used up.
   */
  post(movements: readonly Movement[], flow?: Flow): void {
    if (movements.some(({ amount }) => !Number.isSafeInteger(amount))) throw new Error("A movement needs a whole number of units.");
    const missing = this.shortage(movements);
    if (missing) throw new Error(`"${missing.holder}" has ${missing.held} of ${missing.asset} and needs ${missing.needed}.`);
    const totals = new Map<string, number>();
    for (const { asset, amount } of movements) totals.set(asset, (totals.get(asset) ?? 0) + amount);
    if (!flow && [...totals.values()].some((total) => total !== 0)) throw new Error("What leaves an account must reach another one.");

    for (const { holder, asset, amount } of movements) this.set(holder, asset, this.held(holder, asset) + amount);
    if (!flow) return;
    for (const [asset, total] of totals) {
      const declared = this.flows.get(asset) ?? { issued: 0, produced: 0, consumed: 0 };
      this.flows.set(asset, { ...declared, [flow]: declared[flow] + total });
    }
  }

  /** `opening + issued + produced + consumed` must be `held`. What is used up is negative. */
  totals(): Map<string, Record<Flow, number> & { opening: number; held: number }> {
    const held = new Map<string, number>();
    for (const assets of this.holdings.values()) {
      for (const [asset, amount] of assets) held.set(asset, (held.get(asset) ?? 0) + amount);
    }
    return new Map([...held].map(([asset, amount]) => [asset, {
      ...(this.flows.get(asset) ?? { issued: 0, produced: 0, consumed: 0 }),
      opening: this.opening.get(asset) ?? 0,
      held: amount,
    }]));
  }

  private set(holder: string, asset: string, amount: number): void {
    let assets = this.holdings.get(holder);
    if (!assets) this.holdings.set(holder, assets = new Map());
    assets.set(asset, amount);
  }
}

function net(movements: readonly Movement[]): Map<string, Map<string, number>> {
  const result = new Map<string, Map<string, number>>();
  for (const { holder, asset, amount } of movements) {
    let assets = result.get(holder);
    if (!assets) result.set(holder, assets = new Map());
    assets.set(asset, (assets.get(asset) ?? 0) + amount);
  }
  return result;
}
