import { afterEach, describe, expect, it, vi } from "vitest";
import { EconomyPlugin, FiniteResourcesPlugin, WorldEngine } from "../../src/index.js";
import type { EconomyOptions, EconomyRecipe, EconomyTransaction, LLMAdapter, WorldConfig } from "../../src/index.js";
import { Ledger } from "../../src/economy/Ledger.js";

afterEach(() => { vi.restoreAllMocks(); });

const observe = { content: JSON.stringify({ actionType: "observe" }) };
const quiet = (): LLMAdapter => ({ chat: async () => observe, chatWithTools: async () => observe });

function createWorld(options: Partial<EconomyOptions>, config: Partial<WorldConfig> = {}, agents = ["anna", "bruno", "carla"]) {
  const resources = new FiniteResourcesPlugin();
  const transactions: EconomyTransaction[] = [];
  const economy = new EconomyPlugin({ market: "market", resources, onTransaction: (one) => { transactions.push(one); }, ...options });
  const engine = new WorldEngine({
    worldId: "village", maxTicks: 1, llm: { baseURL: "http://unused.test", apiKey: "unused", model: "mock" }, adapterFactory: quiet, ...config,
  });
  engine.addEntity({ id: "market", kind: "object", state: { prices: { fertiliser: 10, wheat: 2, bread: 3 } } });
  engine.addEntity({ id: "well", kind: "object", state: { quantity: 5 }, affordances: [{ verb: "drink", consumes: 1 }] });
  engine.use(resources).use(economy);
  for (const id of agents) engine.addAgent({ id, role: "person", name: id });
  const call = (agentId: string, tool: string, input: unknown = {}): Promise<any> =>
    economy.tools.find(({ name }) => name === tool)!.execute(input, { ...engine.getContext(), metadata: { currentAgentId: agentId } }) as Promise<any>;
  return { engine, economy, resources, transactions, call };
}

const SHOP = { anna: { money: 100 }, shop: { goods: { fertiliser: 5 }, forSale: { fertiliser: 5 } } };

describe("a purchase", () => {
  it("leaves 70 of 100 to who spends 30, and gives 30 to the seller", async () => {
    const { engine, economy, transactions, call } = createWorld({ holders: SHOP });
    await engine.start();
    expect(await call("anna", "buy_goods", { seller: "shop", good: "fertiliser", quantity: 3 }))
      .toEqual({ bought: { fertiliser: 3 }, paid: 30, account: { holder: "anna", money: 70, goods: { fertiliser: 3 }, forSale: {} } });
    expect(economy.account("shop")).toEqual({ holder: "shop", money: 30, goods: { fertiliser: 2 }, forSale: { fertiliser: 2 } });
    expect(transactions).toEqual([{ type: "sale", tick: 1, from: "shop", to: "anna", money: 30, goods: { fertiliser: 3 } }]);
  });

  it("that cannot happen changes nothing", async () => {
    const { engine, economy, transactions, call } = createWorld({ holders: { anna: { money: 15 }, shop: SHOP.shop, bruno: { goods: { wheat: 4 } } } });
    await engine.start();
    const before = ["anna", "shop", "bruno"].map((holder) => economy.account(holder));
    const refused: Array<[Record<string, unknown>, string]> = [
      [{ seller: "shop", good: "fertiliser", quantity: 2 }, "costs 20 €"],
      [{ seller: "shop", good: "fertiliser", quantity: 6 }, "the offer is 5"],
      [{ seller: "bruno", good: "wheat", quantity: 1 }, "the offer is 0"],
      [{ seller: "shop", good: "gold", quantity: 1 }, "has no price"],
      [{ seller: "shop", good: "constructor", quantity: 1 }, "has no price"],
      [{ seller: "nobody", good: "fertiliser", quantity: 1 }, "does not exist"],
      [{ seller: "anna", good: "fertiliser", quantity: 1 }, "from yourself"],
      ...[-1, 0, NaN, Infinity, "1", null].map((quantity): [Record<string, unknown>, string] =>
        [{ seller: "shop", good: "fertiliser", quantity }, "greater than 0"]),
    ];
    for (const [input, reason] of refused) expect((await call("anna", "buy_goods", input)).error).toContain(reason);
    for (const input of [undefined, "buy", { agentId: "shop" }]) expect(await call("anna", "buy_goods", input)).toHaveProperty("error");
    expect(["anna", "shop", "bruno"].map((holder) => economy.account(holder))).toEqual(before);
    expect(transactions).toEqual([]);
  });

  it("gives a single item to one of two buyers", async () => {
    const { engine, economy, call } = createWorld({ holders: { anna: { money: 50 }, bruno: { money: 50 }, shop: { goods: { fertiliser: 1 }, forSale: { fertiliser: 1 } } } });
    await engine.start();
    const answers = await Promise.all(["anna", "bruno"].map((id) => call(id, "buy_goods", { seller: "shop", good: "fertiliser", quantity: 1 })));
    expect(answers.filter(({ error }) => error)).toHaveLength(1);
    expect(economy.account("shop")).toMatchObject({ money: 10, goods: {} });
    expect(economy.account("anna").money + economy.account("bruno").money).toBe(90);
  });

  it("of a very small quantity is not free", async () => {
    const { engine, call } = createWorld({ holders: { anna: { money: 1 }, shop: { goods: { wheat: 1 }, forSale: { wheat: 1 } } } });
    await engine.start();
    expect(await call("anna", "buy_goods", { seller: "shop", good: "wheat", quantity: 0.001 })).toMatchObject({ paid: 0.01 });
  });

  it("needs an offer, which its owner makes and withdraws", async () => {
    const { engine, call } = createWorld({ holders: { anna: { money: 50 }, bruno: { goods: { wheat: 4 } } } });
    await engine.start();
    expect(await call("bruno", "offer_goods", { good: "wheat", quantity: 5 })).toEqual({ error: "You only have 4 of wheat." });
    expect(await call("bruno", "offer_goods", { good: "wheat", quantity: 2 })).toEqual({ forSale: { wheat: 2 } });
    expect((await call("anna", "view_market")).offers).toEqual([{ seller: "bruno", good: "wheat", quantity: 2 }]);
    expect(await call("anna", "buy_goods", { seller: "bruno", good: "wheat", quantity: 1 })).toMatchObject({ paid: 2 });
    expect(await call("bruno", "offer_goods", { good: "wheat", quantity: 0 })).toEqual({ forSale: {} });
    expect((await call("anna", "buy_goods", { seller: "bruno", good: "wheat", quantity: 1 })).error).toContain("the offer is 0");
  });
});

describe("a price shock", () => {
  it("of 1.8 counts from its tick, and only for that good", async () => {
    const { engine, economy } = createWorld({ holders: SHOP }, { maxTicks: 4 });
    engine.intervene({ id: "shortage", atTick: 3, entityState: { market: { priceMultipliers: { fertiliser: 1.8 } } } });
    const prices: Array<[number | undefined, number | undefined]> = [];
    engine.use({ name: "watch", version: "1.0.0", afterTick: async () => { prices.push([economy.priceOf("fertiliser"), economy.priceOf("wheat")]); } });
    await engine.start();
    expect(prices).toEqual([[10, 2], [10, 2], [18, 2], [18, 2]]);
  });

  it("with a value that is not a price stops the sale of that good", async () => {
    const { engine, call } = createWorld({ holders: SHOP });
    engine.intervene({ id: "mistake", atTick: 1, entityState: { market: { priceMultipliers: { fertiliser: "high" } } } });
    await engine.start();
    expect(await call("anna", "buy_goods", { seller: "shop", good: "fertiliser", quantity: 1 })).toHaveProperty("error");
    expect((await call("anna", "view_market")).prices).toEqual({ wheat: 2, bread: 3 });
  });
});

describe("production and consumption", () => {
  const recipes: EconomyRecipe[] = [
    { id: "grow_wheat", by: ["bruno"], inputs: { fertiliser: 1 }, outputs: { wheat: 10 }, takes: { well: 2 } },
    { id: "bake", inputs: { wheat: 2 }, outputs: { bread: 1 }, timesPerTick: 2 },
  ];

  it("use up what they need, take from the well, and are counted", async () => {
    const { engine, economy, resources, call } = createWorld({ recipes, holders: { bruno: { goods: { fertiliser: 3 } } } }, { maxTicks: 3 });
    const results: unknown[] = [];
    engine.use({ name: "farm", version: "1.0.0", afterTick: async () => { results.push(await call("bruno", "produce_goods", { recipe: "grow_wheat" })); } });
    await engine.start();
    expect(results[1]).toMatchObject({ produced: { wheat: 10 } });
    expect(results[2]).toEqual({ error: "well does not have enough: 2 needed, 1 left." });
    expect(resources.balances()).toEqual([{ entityId: "well", initial: 5, added: 0, taken: 4, quantity: 1, unexplained: 0 }]);
    expect(economy.account("bruno").goods).toEqual({ fertiliser: 1, wheat: 20 });

    expect(await call("bruno", "consume_goods", { good: "wheat", quantity: 1.5 })).toMatchObject({ consumed: { wheat: 1.5 } });
    expect(await call("bruno", "consume_goods", { good: "wheat", quantity: 100 })).toHaveProperty("error");
    expect(economy.totals().goods["wheat"]).toEqual({ opening: 0, issued: 0, produced: 20, consumed: 1.5, held: 18.5 });
  });

  it("are refused to others, without inputs, and beyond the limit of the tick", async () => {
    const { engine, call } = createWorld({ recipes, holders: { anna: { goods: { wheat: 5 } } } });
    await engine.start();
    expect((await call("anna", "produce_goods", { recipe: "grow_wheat" })).error).toContain("You can make: bake");
    expect((await call("carla", "produce_goods", { recipe: "bake" })).error).toContain("needs 2 of wheat");
    const answers = [];
    for (let i = 0; i < 3; i++) answers.push(await call("anna", "produce_goods", { recipe: "bake" }));
    expect(answers.map(({ error }) => error)).toEqual([undefined, undefined, expect.stringContaining("later")]);
  });
});

describe("what an agent can know", () => {
  it("is its own account, and those it has permission for", async () => {
    const { engine, call } = createWorld({ holders: { ...SHOP, bruno: { money: 7 } }, mayKnow: (agentId, holder) => agentId === "bruno" && holder === "shop" });
    await engine.start();
    expect(await call("anna", "view_account")).toMatchObject({ holder: "anna", money: 100 });
    const refusal = await call("anna", "view_account", { holder: "bruno" });
    expect(refusal).toEqual({ error: "You cannot know the accounts of others." });
    expect(await call("anna", "view_account", { holder: "nobody" })).toEqual(refusal);
    expect(await call("bruno", "view_account", { holder: "shop" })).toMatchObject({ holder: "shop", money: 0 });
    // The seller is not told what the buyer has left, and the market shows no money.
    expect(JSON.stringify(await call("anna", "view_market"))).not.toContain("money");
  });

  it("does not include the agent named by the model", async () => {
    const { engine, economy, call } = createWorld({ holders: { anna: { money: 100 }, bruno: { money: 5 } } });
    await engine.start();
    expect(await call("bruno", "pay_money", { to: "constructor", amount: 5 })).toHaveProperty("error");
    await call("bruno", "pay_money", { to: "carla", amount: 5, from: "anna", agentId: "anna" });
    expect(["anna", "bruno", "carla"].map((id) => economy.account(id).money)).toEqual([100, 0, 5]);
  });
});

describe("conservation", () => {
  /** The same numbers at every run. */
  function createRandom(seed: number): () => number {
    let state = seed;
    return () => (state = (state * 48271) % 2147483647) / 2147483647;
  }

  it("holds after any sequence of actions, at every step", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let done = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const random = createRandom(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
      const people = ["anna", "bruno", "carla", "shop"];
      const goods = ["fertiliser", "wheat", "bread", "gold"];
      const { engine, economy, transactions, call } = createWorld({
        holders: Object.fromEntries(people.map((id) => [id, { money: Math.round(random() * 1e4) / 100, goods: { wheat: 10 * random(), fertiliser: 3 }, forSale: { wheat: 5, fertiliser: 3 } }])),
        recipes: [{ id: "bake", inputs: { wheat: 0.333 }, outputs: { bread: 0.1 }, timesPerTick: 100 }],
      });
      await engine.start();
      const amount = (): unknown => pick([random(), random() * 10, 0.1, 1 / 3, 1, 1e-9, -1, NaN, 1e300]);
      for (let step = 0; step < 200; step++) {
        const [agentId, good] = [pick(people), pick(goods)];
        await pick([
          () => call(agentId, "buy_goods", { seller: pick(people), good, quantity: amount() }),
          () => call(agentId, "offer_goods", { good, quantity: amount() }),
          () => call(agentId, "pay_money", { to: pick(people), amount: amount() }),
          () => call(agentId, "consume_goods", { good, quantity: amount() }),
          () => call(agentId, "produce_goods", { recipe: "bake" }),
          async () => economy.issue(agentId, { money: 0.07, goods: { wheat: 0.3 } }),
        ])();
        // Throws when an account does not balance, in whole units, so without tolerance.
        await economy.afterTick();
        for (const id of people) {
          const { money, goods: stock } = economy.account(id);
          expect(Math.min(money, ...Object.values(stock))).toBeGreaterThanOrEqual(0);
        }
      }
      expect(economy.totals().money).toMatchObject({ produced: 0, consumed: 0 });
      done += transactions.length;
    }
    expect(done).toBeGreaterThan(1000);
  });

  it("is enforced by the ledger, whoever writes to it", () => {
    const ledger = new Ledger();
    ledger.open("a", "wheat", 5);
    expect(() => ledger.post([{ holder: "b", asset: "wheat", amount: 1 }])).toThrow("must reach another one");
    expect(() => ledger.post([{ holder: "a", asset: "wheat", amount: -6 }, { holder: "b", asset: "wheat", amount: 6 }])).toThrow("needs 6");
    expect(() => ledger.post([{ holder: "a", asset: "wheat", amount: 0.5 }], "issued")).toThrow("whole number");
    expect(ledger.totals().get("wheat")).toEqual({ opening: 5, issued: 0, produced: 0, consumed: 0, held: 5 });
  });
});

describe("in a world", () => {
  it("a model buys through the tool, and what it only says costs nothing", async () => {
    const answers = [
      { content: JSON.stringify({ actionType: "speak", content: "I buy 4 bags of fertiliser" }) },
      { content: "", toolCalls: [{ id: "1", name: "buy_goods", arguments: { seller: "shop", good: "fertiliser", quantity: 1 } }] },
    ];
    const next = async () => answers.shift() ?? observe;
    const { engine, economy } = createWorld({ holders: SHOP }, { maxTicks: 3, adapterFactory: () => ({ chat: next, chatWithTools: next }) }, ["anna"]);
    await engine.start();
    expect(economy.account("anna")).toMatchObject({ money: 90, goods: { fertiliser: 1 } });
  });

  it("a purchase that cannot work is refused before a control agent is asked", async () => {
    const { engine, economy } = createWorld({ holders: SHOP });
    await engine.start();
    const buy = economy.tools.find(({ name }) => name === "buy_goods")!;
    const ctx = { ...engine.getContext(), metadata: { currentAgentId: "anna" } };
    expect(await buy.validate!({ seller: "shop", good: "fertiliser", quantity: 50 }, ctx)).toContain("the offer is 5");
    expect(await buy.validate!({ seller: "shop", good: "fertiliser", quantity: 1 }, ctx)).toBeUndefined();
    expect(economy.account("anna").money).toBe(100);
  });

  it("a listener that fails does not undo a transaction", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { engine, economy, call } = createWorld({ holders: SHOP, onTransaction: () => { throw new Error("disk full"); } });
    await engine.start();
    await call("anna", "pay_money", { to: "bruno", amount: 1 });
    expect(economy.account("bruno").money).toBe(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("The transaction is done"), expect.any(Error));
  });

  it("wrong settings are refused before the first tick", async () => {
    const plugin = (options: Partial<EconomyOptions>) => () => new EconomyPlugin({ market: "market", ...options });
    expect(plugin({ holders: { anna: { money: -1 } } })).toThrow('money of "anna"');
    expect(plugin({ holders: { anna: { goods: { money: 1 } } } })).toThrow('named "money"');
    expect(plugin({ recipes: [{ id: "x", outputs: { wheat: NaN } }] })).toThrow("wheat in outputs");
    expect(plugin({ recipes: [{ id: "x", outputs: {}, takes: { well: 1 } }] })).toThrow('"resources"');
    expect(plugin({ resources: new FiniteResourcesPlugin(), recipes: [{ id: "x", outputs: {}, takes: { well: 0 } }] })).toThrow("more than 0");
    await expect(createWorld({ market: "elsewhere" }).engine.start()).rejects.toThrow('needs an entity "elsewhere"');
    const { engine, economy } = createWorld({});
    await engine.start();
    expect(() => economy.issue("nobody", { money: 1 })).toThrow('no holder "nobody"');
  });
});
