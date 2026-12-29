import type { AgentTool, WorldSimPlugin } from "../../types/PluginTypes.js";
import type { Affordance } from "../../types/AffordanceTypes.js";
import type { Entity, EntityRegistry } from "../../types/EntityTypes.js";
import type { InterventionRecord } from "../../types/InterventionTypes.js";
import type { WorldContext } from "../../types/WorldTypes.js";
import { distanceKm, type LocationIndex } from "../../location/LocationIndex.js";
import type { ConfigurablePlugin, PluginRuntimeContext } from "../capabilities/ConfigurablePlugin.js";
import { DEFAULT_LOCALE, perLocale } from "../../prompts/locale.js";
import type { Locale } from "../../types/LocaleTypes.js";
import { resourceTexts } from "./locales/resources.js";

export const FINITE_RESOURCES_PLUGIN = "finite-resources";

export interface ResourceUse {
  agentId: string;
  entity: Entity;
  affordance: Affordance;
}

export interface FiniteResourcesOptions {
  /**
   * How close an agent must be, in km. Default: 0.05. Not checked when the position of the agent or
   * of the entity is unknown.
   */
  reachKm?: number | undefined;
  /**
   * Whether an agent meets a label of `requires.actor`. Without it, an affordance with such a label
   * cannot be used.
   */
  actorMeets?: ((agentId: string, label: string) => boolean) | undefined;
  /** A precondition of your own: why this use cannot happen, or nothing. It must change nothing. */
  check?: ((use: ResourceUse) => string | undefined) | undefined;
}

/** `initial + added - taken` is `quantity`, unless something else wrote to it. */
export interface ResourceBalance {
  entityId: string;
  initial: number;
  /** From `add()` and from interventions, which can also lower it. */
  added: number;
  /** By agents. */
  taken: number;
  quantity: number;
  /** What nobody accounts for. Anything but 0 means that other code changed the quantity. */
  unexplained: number;
}

type ResourceTexts = (typeof resourceTexts)[Locale];

interface Account {
  initial: number;
  added: number;
  taken: number;
}

/**
 * Lets agents use entities through one tool, `use_entity`, and takes what they use from
 * `state.quantity`. The check and the write happen together, so two agents cannot take the same
 * unit. Saying that one drinks takes nothing, and satisfies no need that a resource covers.
 */
export class FiniteResourcesPlugin implements WorldSimPlugin, ConfigurablePlugin {
  readonly name = FINITE_RESOURCES_PLUGIN;
  readonly version = "1.0.0";
  /** The tool in the language of the world. */
  readonly toolsIn = perLocale((locale): AgentTool[] => {
    const t = resourceTexts[locale];
    return [{
      name: "use_entity",
      effect: "simulated-write",
      description: t.useEntity,
      inputSchema: {
        type: "object",
        properties: {
          entityId: { type: "string", description: t.entityId },
          verb: { type: "string", description: t.verb },
        },
        required: ["entityId", "verb"],
      },
      validate: async (input, ctx) => {
        const use = this.resolve(input, ctx, t);
        return typeof use === "string" ? use : undefined;
      },
      execute: async (input, ctx) => this.use(input, ctx, t),
    }];
  });

  private readonly accounts = new Map<Entity, Account>();
  private entities: EntityRegistry | undefined;
  private locations: LocationIndex | undefined;

  constructor(private readonly options: FiniteResourcesOptions = {}) {}

  get tools(): AgentTool[] {
    return this.toolsIn(DEFAULT_LOCALE);
  }

  onRuntimeReady({ entityRegistry, locationIndex }: PluginRuntimeContext): void {
    this.entities = entityRegistry;
    this.locations = locationIndex;
    const entities = [...entityRegistry?.values() ?? []];
    const problems = resourceProblems(entities);
    if (problems.length > 0) throw new Error(problems.join(" "));
    for (const entity of entities) if (isLimited(entity)) this.accountOf(entity);
  }

  async onInterventionApplied({ entityState }: InterventionRecord): Promise<void> {
    for (const { entityId, before, after } of entityState ?? []) {
      const entity = this.entities?.get(entityId);
      if (!entity || !isLimited(entity) || !("quantity" in after)) continue;
      const was = quantityIn(before) ?? 0;
      this.accountOf(entity, was).added += (quantityIn(after) ?? 0) - was;
    }
  }

  async onWorldStop(): Promise<void> {
    for (const { entityId, unexplained } of this.balances()) {
      if (unexplained !== 0) {
        console.warn(`[FiniteResourcesPlugin] The quantity of "${entityId}" is off by ${unexplained}: something changed it without add() or an intervention.`);
      }
    }
  }

  /** Puts units into an entity, such as rain into a well. */
  add(entityId: string, amount: number): void {
    const entity = this.entities?.get(entityId);
    if (!entity) throw new Error(`There is no entity "${entityId}".`);
    if (!isPositive(amount)) throw new Error(`The amount to add must be a positive number, not ${amount}.`);
    const account = this.accountOf(entity);
    entity.state = { ...entity.state, quantity: (quantityIn(entity.state) ?? 0) + amount };
    account.added += amount;
  }

  /** Units left in an entity. 0 when there is no such entity. */
  available(entityId: string): number {
    return quantityIn(this.entities?.get(entityId)?.state) ?? 0;
  }

  /** Takes units from an entity, for other code that uses them up. Takes nothing if there are not enough. */
  take(entityId: string, amount: number): void {
    const entity = this.entities?.get(entityId);
    if (!entity) throw new Error(`There is no entity "${entityId}".`);
    if (!isPositive(amount)) throw new Error(`The amount to take must be a positive number, not ${amount}.`);
    const quantity = this.available(entityId);
    if (quantity < amount) throw new Error(`"${entityId}" has ${quantity} units left, not ${amount}.`);
    const account = this.accountOf(entity);
    entity.state = { ...entity.state, quantity: quantity - amount };
    account.taken += amount;
  }

  /** One for each entity with limited uses, also after it was removed. */
  balances(): ResourceBalance[] {
    return [...this.accounts].map(([entity, { initial, added, taken }]) => {
      const quantity = quantityIn(entity.state) ?? 0;
      const difference = quantity - (initial + added - taken);
      // Sums of decimals are never exact.
      const exact = Math.abs(difference) <= 1e-9 * Math.max(1, initial, Math.abs(added), taken);
      return { entityId: entity.id, initial, added, taken, quantity, unexplained: exact ? 0 : difference };
    });
  }

  private use(input: unknown, ctx: WorldContext, t: ResourceTexts): Record<string, unknown> {
    // Nothing here waits, so no other agent can act between the check and the write.
    const use = this.resolve(input, ctx, t);
    if (typeof use === "string") return { error: use };
    const { entity, affordance } = use;
    const result = { verb: affordance.verb, entityId: entity.id };
    if (affordance.consumes === undefined) return result;
    const account = this.accountOf(entity);
    const remaining = quantityIn(entity.state)! - affordance.consumes;
    entity.state = { ...entity.state, quantity: remaining };
    account.taken += affordance.consumes;
    return { ...result, taken: affordance.consumes, remaining };
  }

  /** The use, or why it cannot happen. */
  private resolve(input: unknown, ctx: WorldContext, t: ResourceTexts): ResourceUse | string {
    const { entityId, verb } = (input ?? {}) as { entityId?: unknown; verb?: unknown };
    const agentId = String(ctx.metadata["currentAgentId"] ?? "");
    const entity = this.entities?.get(String(entityId));
    if (!entity) return t.noEntity(String(entityId));
    const name = entity.name ?? entity.id;
    const known = entity.affordances ?? [];
    const affordance = known.find((one) => one.verb.toLowerCase() === String(verb).toLowerCase());
    if (!affordance) return t.noVerb(name, String(verb), known.map((one) => one.verb).join(", "));
    if (!this.isInReach(agentId, entity)) return t.tooFar(name);
    const { actor = [], target = [] } = affordance.requires ?? {};
    const missing = [
      ...target.filter((label) => !entity.state?.[label]),
      ...actor.filter((label) => !this.options.actorMeets?.(agentId, label)),
    ];
    if (missing.length > 0) return t.missing(affordance.verb, missing.join(", "));
    if (affordance.consumes !== undefined) {
      const quantity = quantityIn(entity.state) ?? 0;
      if (!isPositive(affordance.consumes)) return t.unusable(affordance.verb);
      if (quantity < affordance.consumes) return t.notEnough(name, affordance.consumes, quantity);
    }
    const use = { agentId, entity, affordance };
    return this.options.check?.(use) ?? use;
  }

  private isInReach(agentId: string, entity: Entity): boolean {
    const from = this.locations?.getLocation(agentId);
    return !from || !entity.position || distanceKm(from, entity.position) <= (this.options.reachKm ?? 0.05);
  }

  private accountOf(entity: Entity, initial = quantityIn(entity.state) ?? 0): Account {
    let account = this.accounts.get(entity);
    if (!account) this.accounts.set(entity, account = { initial, added: 0, taken: 0 });
    return account;
  }
}

/** The entity has at least one use that takes units from it. */
export function isLimited({ affordances = [] }: Entity): boolean {
  return affordances.some(({ consumes }) => consumes !== undefined);
}

/** What is wrong in the declaration of the entities with limited uses. */
export function resourceProblems(entities: Iterable<Entity>): string[] {
  const problems: string[] = [];
  for (const entity of entities) {
    if (!isLimited(entity)) continue;
    for (const { verb, consumes } of entity.affordances ?? []) {
      if (consumes !== undefined && !isPositive(consumes)) {
        problems.push(`Entity "${entity.id}": "consumes" of "${verb}" must be a positive number.`);
      }
    }
    if (quantityIn(entity.state) === undefined) {
      problems.push(`Entity "${entity.id}" has limited uses, so its state needs a "quantity" of 0 or more.`);
    }
  }
  return problems;
}

function quantityIn(state: Entity["state"]): number | undefined {
  const quantity = state?.["quantity"];
  return typeof quantity === "number" && Number.isFinite(quantity) && quantity >= 0 ? quantity : undefined;
}

function isPositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}
