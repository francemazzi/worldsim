import type { AgentRegistry } from "../../agents/AgentRegistry.js";
import { Ledger, MONEY, type Flow, type Movement } from "../../economy/Ledger.js";
import type { EconomyAccount, EconomyHolder, EconomyRecipe, EconomyTotal, EconomyTransaction, Goods } from "../../types/EconomyTypes.js";
import type { EntityRegistry } from "../../types/EntityTypes.js";
import type { AgentTool, WorldSimPlugin } from "../../types/PluginTypes.js";
import type { WorldContext } from "../../types/WorldTypes.js";
import type { ConfigurablePlugin, PluginRuntimeContext } from "../capabilities/ConfigurablePlugin.js";
import { DEFAULT_LOCALE, perLocale } from "../../prompts/locale.js";
import type { Locale } from "../../types/LocaleTypes.js";
import { economyTexts } from "./locales/economy.js";
import type { FiniteResourcesPlugin } from "./FiniteResourcesPlugin.js";

export interface EconomyOptions {
  /**
   * ID of the entity that holds the prices. Its state has `prices`, the money for one unit of each
   * good, and can have `priceMultipliers`. An intervention changes them with `entityState`.
   */
  market: string;
  /** What agents and entities such as a shop have at the start. Agents left out start with nothing. */
  holders?: Record<string, EconomyHolder> | undefined;
  recipes?: EconomyRecipe[] | undefined;
  /** For recipes that take from entities, such as water from a well. */
  resources?: FiniteResourcesPlugin | undefined;
  /** Whether an agent can see the money and goods of another holder. Default: never. */
  mayKnow?: ((agentId: string, holder: string) => boolean) | undefined;
  /** Shown to agents next to amounts. Default: `"€"`. */
  currency?: string | undefined;
  /** Called after each change. */
  onTransaction?: ((transaction: EconomyTransaction) => void) | undefined;
}

type EconomyTexts = (typeof economyTexts)[Locale];

/** A change that can happen now, or why it cannot. */
type Plan = string | { commit: () => Record<string, unknown> };

/** Money has cents and goods have thousandths, stored as whole numbers. */
const CENTS = 100;
const THOUSANDTHS = 1000;
const LARGEST = 1e9;

/**
 * Accounts, stocks, prices and trades. The model decides what to buy and why, and this plugin does
 * the sums. Each change is checked and written in one step, all of it or nothing, so two agents
 * cannot buy the same item. The agent that acts comes from the engine, not from the model.
 */
export class EconomyPlugin implements WorldSimPlugin, ConfigurablePlugin {
  readonly name = "economy";
  readonly version = "1.0.0";
  /** The tools in the language of the world. */
  readonly toolsIn = perLocale((locale) => this.createTools(locale));

  private readonly ledger = new Ledger();
  private readonly offers = new Map<string, Map<string, number>>();
  private readonly recipes: Map<string, EconomyRecipe>;
  private readonly uses = new Map<string, { tick: number; count: number }>();
  private agents: AgentRegistry | undefined;
  private entities: EntityRegistry | undefined;
  private tick = 0;

  constructor(private readonly options: EconomyOptions) {
    for (const [holder, { money = 0, goods = {}, forSale = {} }] of Object.entries(options.holders ?? {})) {
      this.ledger.open(holder, MONEY, configured(money, CENTS, `money of "${holder}"`));
      for (const [good, amount] of goodsIn(goods, `goods of "${holder}"`)) this.ledger.open(holder, good, amount);
      this.offers.set(holder, new Map(goodsIn(forSale, `forSale of "${holder}"`)));
    }
    this.recipes = new Map((options.recipes ?? []).map((recipe) => [recipe.id, recipe]));
    for (const { id, inputs = {}, outputs, takes = {}, timesPerTick = 1 } of this.recipes.values()) {
      goodsIn(inputs, `inputs of "${id}"`);
      goodsIn(outputs, `outputs of "${id}"`);
      if (!(timesPerTick > 0)) throw new Error(`EconomyPlugin: timesPerTick of "${id}" must be greater than 0.`);
      const wrong = Object.keys(takes).find((entityId) => !(takes[entityId]! > 0));
      if (wrong) throw new Error(`EconomyPlugin: "${id}" must take more than 0 from "${wrong}".`);
      if (Object.keys(takes).length > 0 && !options.resources) {
        throw new Error(`EconomyPlugin: "${id}" takes from entities, so the plugin needs the "resources" option.`);
      }
    }
  }

  get tools(): AgentTool[] {
    return this.toolsIn(DEFAULT_LOCALE);
  }

  onRuntimeReady({ agentRegistry, entityRegistry }: PluginRuntimeContext): void {
    this.agents = agentRegistry;
    this.entities = entityRegistry;
    const { market } = this.options;
    const prices = entityRegistry?.get(market)?.state?.["prices"];
    if (typeof prices !== "object" || prices === null) {
      throw new Error(`EconomyPlugin needs an entity "${market}" with "prices" in its state. Add it with engine.addEntity().`);
    }
    const wrong = Object.keys(prices).filter((good) => this.priceOf(good) === undefined);
    if (wrong.length > 0) throw new Error(`EconomyPlugin: these prices are not numbers of 0 or more: ${wrong.join(", ")}.`);
  }

  async onWorldTick(tick: number): Promise<void> {
    this.tick = tick;
  }

  /** The books are checked at the end of every tick. An error here is a defect of the plugin. */
  async afterTick(): Promise<void> {
    for (const [asset, { opening, issued, produced, consumed, held }] of this.ledger.totals()) {
      if (opening + issued + produced + consumed !== held) throw new Error(`The accounts of "${asset}" do not balance.`);
    }
  }

  account(holder: string): EconomyAccount {
    const goods = [...this.ledger.assetsOf(holder)].filter(([asset, amount]) => asset !== MONEY && amount > 0);
    return {
      holder,
      money: this.ledger.held(holder, MONEY) / CENTS,
      goods: Object.fromEntries(goods.map(([good, amount]) => [good, amount / THOUSANDTHS])),
      forSale: this.forSaleBy(holder),
    };
  }

  /** The price of one unit now, with its multiplier. Undefined when the good has none. */
  priceOf(good: string): number | undefined {
    const cents = this.priceInCents(good);
    return cents === undefined ? undefined : cents / CENTS;
  }

  /** Where all the money and goods come from, and where they went. */
  totals(): { money: EconomyTotal; goods: Record<string, EconomyTotal> } {
    const totals = [...this.ledger.totals()].map(([asset, { consumed, ...rest }]) => {
      const unit = asset === MONEY ? CENTS : THOUSANDTHS;
      const values = { ...rest, consumed: consumed === 0 ? 0 : -consumed };
      return [asset, Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value / unit]))] as const;
    });
    const { [MONEY]: money, ...goods } = Object.fromEntries(totals) as unknown as Record<string, EconomyTotal>;
    return { money: money ?? { opening: 0, issued: 0, produced: 0, consumed: 0, held: 0 }, goods };
  }

  /** Puts money or goods into the world, such as a subsidy or a delivery from outside. */
  issue(holder: string, { money = 0, goods = {} }: { money?: number; goods?: Goods }): void {
    if (this.agents && this.holderFrom(holder) === undefined) throw new Error(`EconomyPlugin: there is no holder "${holder}".`);
    const movements = [
      { holder, asset: MONEY, amount: configured(money, CENTS, "money to issue") },
      ...goodsIn(goods, "goods to issue").map(([asset, amount]) => ({ holder, asset, amount })),
    ].filter(({ amount }) => amount > 0);
    this.post(movements, { type: "issue", to: holder, money, goods }, "issued");
  }

  // ── What agents do ──────────────────────────────────────────────

  private buy(agentId: string, { seller, good, quantity }: Record<string, unknown>, t: EconomyTexts): Plan {
    const from = this.holderFrom(seller);
    const amount = quantityFrom(quantity);
    if (from === undefined) return t.noHolder(String(seller));
    if (from === agentId) return t.ownSeller;
    if (amount === undefined) return t.wrongQuantity;
    const name = String(good);
    const price = this.priceInCents(name);
    if (price === undefined) return t.noPrice(name);
    const available = this.available(from, name);
    if (available < amount) return t.notOffered(from, amount / THOUSANDTHS, name, available / THOUSANDTHS);
    // Rounded up: a very small quantity is not free.
    const cost = Math.ceil((price * amount) / THOUSANDTHS);
    const movements: Movement[] = [
      { holder: agentId, asset: MONEY, amount: -cost },
      { holder: from, asset: MONEY, amount: cost },
      { holder: from, asset: name, amount: -amount },
      { holder: agentId, asset: name, amount },
    ];
    if (this.ledger.shortage(movements)) {
      return t.tooExpensive(this.showMoney(cost), this.showMoney(this.ledger.held(agentId, MONEY)));
    }
    return {
      commit: () => {
        this.post(movements, { type: "sale", from, to: agentId, money: cost / CENTS, goods: { [name]: amount / THOUSANDTHS } });
        this.offers.get(from)!.set(name, this.offers.get(from)!.get(name)! - amount);
        return { bought: { [name]: amount / THOUSANDTHS }, paid: cost / CENTS, account: this.account(agentId) };
      },
    };
  }

  private pay(agentId: string, { to, amount }: Record<string, unknown>, t: EconomyTexts): Plan {
    const holder = this.holderFrom(to);
    const cents = toUnits(amount, CENTS);
    if (holder === undefined) return t.noHolder(String(to));
    if (holder === agentId) return t.ownReceiver;
    if (!cents) return t.wrongAmount;
    const movements = [{ holder: agentId, asset: MONEY, amount: -cents }, { holder, asset: MONEY, amount: cents }];
    if (this.ledger.shortage(movements)) return t.onlyMoney(this.showMoney(this.ledger.held(agentId, MONEY)));
    return {
      commit: () => {
        this.post(movements, { type: "payment", from: agentId, to: holder, money: cents / CENTS });
        return { paid: cents / CENTS, account: this.account(agentId) };
      },
    };
  }

  private offer(agentId: string, { good, quantity }: Record<string, unknown>, t: EconomyTexts): Plan {
    const name = String(good);
    const amount = toUnits(quantity, THOUSANDTHS);
    if (amount === undefined) return t.wrongOffer;
    const held = name === MONEY ? 0 : this.ledger.held(agentId, name);
    if (held < amount) return t.onlyGoods(held / THOUSANDTHS, name);
    if (amount > 0 && this.priceInCents(name) === undefined) return t.noPrice(name);
    return {
      commit: () => {
        if (!this.offers.has(agentId)) this.offers.set(agentId, new Map());
        this.offers.get(agentId)!.set(name, amount);
        return { forSale: this.forSaleBy(agentId) };
      },
    };
  }

  private consume(agentId: string, { good, quantity }: Record<string, unknown>, t: EconomyTexts): Plan {
    const name = String(good);
    const amount = quantityFrom(quantity);
    if (amount === undefined) return t.wrongQuantity;
    const held = name === MONEY ? 0 : this.ledger.held(agentId, name);
    if (held < amount) return t.onlyGoods(held / THOUSANDTHS, name);
    return {
      commit: () => {
        const goods = { [name]: amount / THOUSANDTHS };
        this.post([{ holder: agentId, asset: name, amount: -amount }], { type: "consumption", from: agentId, goods }, "consumed");
        return { consumed: goods, account: this.account(agentId) };
      },
    };
  }

  private produce(agentId: string, { recipe: id }: Record<string, unknown>, t: EconomyTexts): Plan {
    const recipe = this.recipes.get(String(id));
    if (!recipe || (recipe.by && !recipe.by.includes(agentId))) {
      return t.noRecipe(String(id), this.recipesOf(agentId).map((one) => one.id).join(", "));
    }
    const { inputs = {}, outputs, takes = {}, timesPerTick = 1 } = recipe;
    const key = JSON.stringify([agentId, recipe.id]);
    const known = this.uses.get(key);
    const count = known?.tick === this.tick ? known.count : 0;
    if (count >= timesPerTick) return t.later(recipe.id);
    const used = goodsIn(inputs, "inputs").map(([asset, amount]) => ({ holder: agentId, asset, amount: -amount }));
    const missing = this.ledger.shortage(used);
    if (missing) return t.missing(missing.needed / THOUSANDTHS, missing.asset, missing.held / THOUSANDTHS);
    for (const [entityId, amount] of Object.entries(takes)) {
      const left = this.options.resources!.available(entityId);
      if (left < amount) return t.notEnough(entityId, amount, left);
    }
    return {
      commit: () => {
        for (const [entityId, amount] of Object.entries(takes)) this.options.resources!.take(entityId, amount);
        this.uses.set(key, { tick: this.tick, count: count + 1 });
        if (used.length > 0) this.ledger.post(used, "consumed");
        this.post(
          goodsIn(outputs, "outputs").map(([asset, amount]) => ({ holder: agentId, asset, amount })),
          { type: "production", from: agentId, goods: outputs, used: inputs },
          "produced",
        );
        return { produced: outputs, account: this.account(agentId) };
      },
    };
  }

  private viewAccount(agentId: string, { holder: asked }: Record<string, unknown>, t: EconomyTexts): Record<string, unknown> {
    const holder = asked === undefined || asked === "" ? agentId : this.holderFrom(asked);
    // The same answer for both, so that a refusal says nothing about the other.
    if (holder === undefined || (holder !== agentId && !this.options.mayKnow?.(agentId, holder))) {
      return { error: t.private };
    }
    return { ...this.account(holder), currency: this.currency };
  }

  private viewMarket(agentId: string): Record<string, unknown> {
    const goods = Object.keys((this.entities?.get(this.options.market)?.state?.["prices"] ?? {}) as Goods);
    return {
      currency: this.currency,
      prices: Object.fromEntries(goods.flatMap((good) => {
        const price = this.priceOf(good);
        return price === undefined ? [] : [[good, price]];
      })),
      offers: [...this.offers.keys()].flatMap((seller) =>
        (seller === agentId ? [] : Object.entries(this.forSaleBy(seller)).map(([good, quantity]) => ({ seller, good, quantity })))),
      ...(this.recipes.size > 0 ? {
        recipes: this.recipesOf(agentId).map(({ id, inputs = {}, outputs, takes = {} }) => ({ id, inputs, outputs, takes })),
      } : {}),
    };
  }

  // ── Helpers ─────────────────────────────────────────────────────

  private get currency(): string {
    return this.options.currency ?? "€";
  }

  private showMoney(cents: number): string {
    return `${cents / CENTS} ${this.currency}`;
  }

  private recipesOf(agentId: string): EconomyRecipe[] {
    return [...this.recipes.values()].filter(({ by }) => !by || by.includes(agentId));
  }

  private priceInCents(good: string): number | undefined {
    const { prices, priceMultipliers } = (this.entities?.get(this.options.market)?.state ?? {}) as Record<string, Record<string, unknown> | undefined>;
    if (good === MONEY || !prices || !Object.hasOwn(prices, good)) return undefined;
    const factor = priceMultipliers && Object.hasOwn(priceMultipliers, good) ? priceMultipliers[good] : 1;
    const price = prices[good];
    if (typeof price !== "number" || typeof factor !== "number") return undefined;
    return toUnits(price * factor, CENTS);
  }

  private available(holder: string, good: string): number {
    return Math.min(this.offers.get(holder)?.get(good) ?? 0, this.ledger.held(holder, good));
  }

  private forSaleBy(holder: string): Goods {
    return Object.fromEntries([...this.offers.get(holder)?.keys() ?? []].flatMap((good) => {
      const amount = this.available(holder, good);
      return amount > 0 ? [[good, amount / THOUSANDTHS]] : [];
    }));
  }

  private holderFrom(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    return Object.hasOwn(this.options.holders ?? {}, value) || this.agents?.get(value) ? value : undefined;
  }

  private post(movements: Movement[], transaction: Omit<EconomyTransaction, "tick">, flow?: Flow): void {
    this.ledger.post(movements, flow);
    try {
      this.options.onTransaction?.({ ...transaction, tick: this.tick });
    } catch (error) {
      console.warn("[EconomyPlugin] onTransaction failed. The transaction is done:", error);
    }
  }

  private createTools(locale: Locale): AgentTool[] {
    const t = economyTexts[locale];
    const agentOf = (ctx: WorldContext): string => String(ctx.metadata["currentAgentId"] ?? "");
    const object = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
    const read = (name: string, description: string, properties: Record<string, unknown>, run: (agentId: string, input: Record<string, unknown>) => unknown): AgentTool => ({
      name, description, effect: "read", inputSchema: { type: "object", properties },
      execute: async (input, ctx) => run(agentOf(ctx), object(input)),
    });
    const write = (name: string, description: string, properties: Record<string, unknown>, plan: (agentId: string, input: Record<string, unknown>) => Plan): AgentTool => ({
      name, description, effect: "simulated-write",
      inputSchema: { type: "object", properties, required: Object.keys(properties) },
      validate: async (input, ctx) => {
        const planned = plan(agentOf(ctx), object(input));
        return typeof planned === "string" ? planned : undefined;
      },
      // Nothing waits between the check and the change, so no other agent can come in between.
      execute: async (input, ctx) => {
        const planned = plan(agentOf(ctx), object(input));
        return typeof planned === "string" ? { error: planned } : planned.commit();
      },
    });
    const good = { type: "string", description: t.good };
    const quantity = { type: "number", description: t.quantity };
    const tools = [
      read("view_market", t.viewMarket, {}, (agentId) => this.viewMarket(agentId)),
      read("view_account", t.viewAccount, {
        holder: { type: "string", description: t.holder },
      }, (agentId, input) => this.viewAccount(agentId, input, t)),
      write("buy_goods", t.buyGoods, {
        seller: { type: "string", description: t.seller }, good, quantity,
      }, (agentId, input) => this.buy(agentId, input, t)),
      write("offer_goods", t.offerGoods, { good, quantity },
        (agentId, input) => this.offer(agentId, input, t)),
      write("pay_money", t.payMoney, {
        to: { type: "string", description: t.receiver },
        amount: { type: "number", description: t.amount },
      }, (agentId, input) => this.pay(agentId, input, t)),
      write("consume_goods", t.consumeGoods, { good, quantity },
        (agentId, input) => this.consume(agentId, input, t)),
    ];
    if (this.recipes.size > 0) {
      tools.push(write("produce_goods", t.produceGoods, {
        recipe: { type: "string", description: t.recipe },
      }, (agentId, input) => this.produce(agentId, input, t)));
    }
    return tools;
  }
}

/** A whole number of units, or undefined when it is not a usable amount. */
function toUnits(value: unknown, unit: number): number | undefined {
  return typeof value === "number" && value >= 0 && value <= LARGEST ? Math.round(value * unit) : undefined;
}

function quantityFrom(value: unknown): number | undefined {
  return toUnits(value, THOUSANDTHS) || undefined;
}

function configured(value: number, unit: number, what: string): number {
  const units = toUnits(value, unit);
  if (units === undefined) throw new Error(`EconomyPlugin: ${what} must be a number from 0 to ${LARGEST}, not ${value}.`);
  return units;
}

function goodsIn(goods: Goods, what: string): [string, number][] {
  return Object.entries(goods).map(([good, amount]) => {
    if (good === MONEY) throw new Error(`EconomyPlugin: ${what} cannot have a good named "${MONEY}".`);
    return [good, configured(amount, THOUSANDTHS, `${good} in ${what}`)];
  });
}
