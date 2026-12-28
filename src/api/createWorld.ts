import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compareRuns } from "../journal/compareRuns.js";
import type { LLMAdapterFactory } from "../llm/LLMAdapterPool.js";
import { resolveLlmEnv } from "../llm/resolveLlmEnv.js";
import { compileScenario } from "../scenario/compileScenario.js";
import { createScenario, type ScenarioResult } from "../scenario/createScenario.js";
import type { WorldEngine } from "../engine/WorldEngine.js";
import type { RunComparison } from "../types/ComparisonTypes.js";
import type { WorldIntervention } from "../types/InterventionTypes.js";
import type { ReplayConfig } from "../types/ReplayTypes.js";
import type { SimulationReport } from "../types/ReportTypes.js";
import type { ScenarioConfig, ScenarioPlan } from "../types/ScenarioTypes.js";
import type { CreateWorldOptions, ForkOptions, World, WorldChange } from "../types/WorldApiTypes.js";
import type { InteractionConfig, LLMConfig } from "../types/WorldTypes.js";
import { buildScenario } from "./builtInScenarios.js";

const DEFAULT_POPULATION = 20;

const INTERACTION: Record<NonNullable<CreateWorldOptions["interaction"]>, InteractionConfig> = {
  realistic: {
    mode: "perception",
    defaultSenses: [{ channel: "sound", radiusKm: 0.1 }, { channel: "sight", radiusKm: 0.1 }, { channel: "language", languages: ["en"] }],
  },
  simple: { mode: "legacy" },
};

/**
 * A world in one call, that runs a few ticks at a time and can be forked and compared. It is a
 * short way to a {@link WorldEngine}, which stays the API for everything else.
 */
export function createWorld({ scenario, population, interaction, ...source }: CreateWorldOptions): Promise<World> {
  // A promise, although nothing waits yet: later versions may read files here.
  return new Promise((resolve) => {
    const seed = String(source.seed ?? "worldsim");
    if (typeof scenario !== "string" && population !== undefined) {
      throw new Error("population is for built-in scenarios. A scenario of your own has its own list of agents.");
    }
    const builtIn = typeof scenario === "string" ? buildScenario(scenario, population ?? DEFAULT_POPULATION, seed) : undefined;
    const config = builtIn?.scenario ?? scenario as ScenarioConfig;
    const plan = compileScenario({ ...config, interaction: config.interaction ?? INTERACTION[interaction ?? "realistic"] });
    resolve(new SteppedWorld({
      plan, seed, ...connect(source), directory: source.journal ?? temporaryFolder(),
      setup: (engine) => {
        builtIn?.setup(engine);
        source.setup?.(engine);
      },
    }));
  });
}

/** What every world of a family is made from. */
export interface Recipe {
  plan: ScenarioPlan;
  seed: string;
  llm: LLMConfig;
  adapterFactory: LLMAdapterFactory | undefined;
  directory: string;
  setup: (engine: WorldEngine) => void;
}

interface Origin {
  tick: number;
  /** Undefined for the fork of a world that has not started: they share nothing yet. */
  replay?: ReplayConfig | undefined;
  injected: Array<WorldIntervention & { atTick: number }>;
  seed: string;
}

export class SteppedWorld implements World {
  private readonly result: ScenarioResult;
  private readonly injected: Array<WorldIntervention & { atTick: number }>;
  private readonly seed: string;
  private target = 0;
  private state: "new" | "running" | "waiting" | "over" = "new";

  constructor(private readonly recipe: Recipe, private readonly origin: Origin = { tick: 0, injected: [], seed: recipe.seed }) {
    const { plan, llm, adapterFactory, directory, setup } = recipe;
    this.injected = [...origin.injected];
    this.seed = origin.seed;
    this.result = createScenario({ ...plan, interventions: [...plan.interventions, ...this.injected] }, llm, {
      adapterFactory, log: false,
      // The wait between ticks is for who watches a world, and here nobody does.
      engine: { maxTicks: undefined, tickIntervalMs: 0, seed: origin.seed, journal: { directory }, replay: origin.replay },
    });
    setup(this.engine);
    // The loop finishes the tick and then stops there, until the next run().
    this.engine.on("tick", (tick) => { if (tick >= this.target) void this.engine.pause(); });
  }

  get engine(): WorldEngine {
    return this.result.engine;
  }

  get runId(): string {
    return this.engine.getRunId();
  }

  get journal(): string {
    return join(this.recipe.directory, this.runId);
  }

  get tick(): number {
    return Math.max(this.origin.tick, this.engine.getContext().tickCount);
  }

  async run(ticks: number): Promise<void> {
    if (!Number.isInteger(ticks) || ticks < 1) throw new Error(`run() takes a whole number of ticks, 1 or more, not ${ticks}.`);
    this.checkIdle("run");
    this.target = this.tick + ticks;
    const { state } = this;
    this.state = "running";
    try {
      await (state === "new" ? this.engine.start() : this.engine.resume());
    } catch (error) {
      this.state = "over";
      throw error;
    }
    this.state = this.engine.getStatus() === "paused" ? "waiting" : "over";
    if (this.state === "over") throw new Error(`The world stopped at tick ${this.tick}, before tick ${this.target}.`);
  }

  inject(change: WorldChange): this {
    return this.intervene(this.asIntervention(change));
  }

  /** Like `inject`, with everything an intervention can do. */
  intervene(intervention: Omit<WorldIntervention, "atTick">): this {
    this.checkIdle("inject");
    const scheduled = { ...intervention, atTick: this.tick + 1 };
    this.engine.intervene(scheduled);
    this.injected.push(scheduled);
    return this;
  }

  fork({ seed }: ForkOptions = {}): SteppedWorld {
    this.checkIdle("fork");
    return new SteppedWorld(this.recipe, {
      tick: this.tick, injected: this.injected, seed: seed === undefined ? this.seed : String(seed),
      // A fork that has not run yet has its past in the journal of its own parent.
      replay: this.state === "new" ? this.origin.replay : { from: this.journal, untilTick: this.tick, then: "live" },
    });
  }

  compare(...others: World[]): Promise<RunComparison> {
    return compareRuns([this, ...others].map(({ journal }) => journal));
  }

  report(): SimulationReport | null {
    return this.result.getReport();
  }

  async close(): Promise<void> {
    this.state = "over";
    await this.engine.stop();
  }

  private checkIdle(what: string): void {
    if (this.state === "running") throw new Error(`This world is running. Wait for run() before ${what}().`);
    if (this.state === "over") throw new Error(`This world is over, so it cannot ${what}.`);
  }

  private asIntervention(change: WorldChange): Omit<WorldIntervention, "atTick"> {
    const id = `${change.type}-${this.tick + 1}-${this.injected.length + 1}`;
    switch (change.type) {
      case "announcement": return { id, publicEvent: { text: change.text } };
      case "message": return { id, privateMessage: { to: change.to, text: change.text } };
      case "entity": return { id, entityState: { [change.id]: change.state } };
      case "price-shock": return { id, cause: `The price of ${change.resource} is multiplied by ${change.multiplier}.`, entityState: this.priceShock(change.resource, change.multiplier) };
      default: throw new Error(`There is no change of type "${String((change as { type: unknown }).type)}".`);
    }
  }

  private priceShock(resource: string, multiplier: number): NonNullable<WorldIntervention["entityState"]> {
    if (!(multiplier > 0 && Number.isFinite(multiplier))) throw new Error(`The multiplier of a price must be a positive number, not ${multiplier}.`);
    const market = this.recipe.plan.entities.find(({ state }) => state?.["prices"]);
    if (!market) throw new Error("This world has no market: no entity of the scenario has prices in its state.");
    const prices = market.state!["prices"] as Record<string, unknown>;
    if (!Object.hasOwn(prices, resource)) throw new Error(`"${resource}" has no price in "${market.id}". There is: ${Object.keys(prices).join(", ")}.`);
    // The last ones that were set, also by a change that waits for the next tick.
    const set = [market.state, ...[...this.recipe.plan.interventions, ...this.injected].filter(({ atTick }) => atTick <= this.tick + 1).map(({ entityState }) => entityState?.[market.id])];
    const multipliers = set.reduce<Record<string, number>>(
      (known, state) => (state?.["priceMultipliers"] as Record<string, number> | undefined) ?? known, {},
    );
    return { [market.id]: { priceMultipliers: { ...multipliers, [resource]: (multipliers[resource] ?? 1) * multiplier } } };
  }
}

export function connect({ llm, adapterFactory }: Pick<CreateWorldOptions, "llm" | "adapterFactory">): Pick<Recipe, "llm" | "adapterFactory"> {
  const connection = llm ?? resolveLlmEnv() ?? (adapterFactory && { baseURL: "http://unused.invalid", apiKey: "unused", model: "custom" });
  if (!connection) throw new Error("No model. Set OPENAI_API_KEY or OPENROUTER_API_KEY, or pass llm or adapterFactory.");
  return { llm: connection, adapterFactory };
}

export function temporaryFolder(): string {
  const directory = mkdtempSync(join(tmpdir(), "worldsim-"));
  process.once("exit", () => { rmSync(directory, { recursive: true, force: true }); });
  return directory;
}
