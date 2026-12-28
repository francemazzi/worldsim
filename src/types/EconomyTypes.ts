/** Goods and how much of each. */
export type Goods = Record<string, number>;

export interface EconomyHolder {
  money?: number | undefined;
  goods?: Goods | undefined;
  /** What others can buy from this holder at the start. An agent changes its own with `offer_goods`. */
  forSale?: Goods | undefined;
}

export interface EconomyRecipe {
  /** What agents call it, for example `grow_wheat`. */
  id: string;
  /** Agents that can use it. Default: all. */
  by?: string[] | undefined;
  inputs?: Goods | undefined;
  outputs: Goods;
  /** Units to take from entities with limited uses, by entity ID. Needs the `resources` option. */
  takes?: Record<string, number> | undefined;
  /** How many times an agent can use it in a tick. Default: 1. */
  timesPerTick?: number | undefined;
}

export interface EconomyTransaction {
  type: "sale" | "payment" | "production" | "consumption" | "issue";
  tick: number;
  /** Who gives, pays, produces or uses up. */
  from?: string | undefined;
  to?: string | undefined;
  money?: number | undefined;
  goods?: Goods | undefined;
  /** What production used up. */
  used?: Goods | undefined;
}

/** `opening + issued + produced - consumed` is `held`. */
export interface EconomyTotal {
  opening: number;
  /** Put into the world by the host program. */
  issued: number;
  produced: number;
  consumed: number;
  held: number;
}

export interface EconomyAccount {
  holder: string;
  money: number;
  goods: Goods;
  forSale: Goods;
}
