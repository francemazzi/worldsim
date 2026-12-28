import { worldNow } from "../worldScope.js";
import { createMessageId } from "../../messaging/MessageBus.js";
import { createStimulusId } from "../../perception/StimulusBus.js";
import { parseJsonRules } from "../../rules/JsonRulesParser.js";
import { buildRulesContext } from "../../rules/RulesLoader.js";
import type {
  InterventionEvent,
  InterventionMessage,
  InterventionRecord,
  WorldIntervention,
} from "../../types/InterventionTypes.js";
import type { EntityState } from "../../types/EntityTypes.js";
import type { Rule, RulesContext } from "../../types/RulesTypes.js";
import type { Stimulus } from "../../types/StimulusTypes.js";
import { parseIntervention } from "../interventions.js";
import { recordRules } from "./journalWorld.js";
import type { WorldEngineRuntime } from "./WorldEngineRuntime.js";

type Scheduled = WorldIntervention & { atTick: number };

/** Holds the interventions of a run and applies each one once. An engine is one run. */
export class InterventionScheduler {
  private readonly ids = new Set<string>();
  private readonly pending = new Map<string, Scheduled>();
  /** Last tick whose intervention phase is over. */
  private lastPhase = 0;

  constructor(
    private readonly runtime: WorldEngineRuntime,
    private readonly logEvent: (type: string, agentId: string, payload: unknown) => void,
  ) {}

  add(input: WorldIntervention): void {
    const parsed = parseIntervention(input);
    const earliest = this.lastPhase + 1;
    const scheduled: Scheduled = { ...parsed, atTick: parsed.atTick ?? earliest };
    if (this.ids.has(scheduled.id)) {
      throw new Error(`Intervention "${scheduled.id}" is already declared.`);
    }
    if (scheduled.atTick < earliest) {
      throw new Error(
        `Intervention "${scheduled.id}" is set for tick ${scheduled.atTick}, but the next one that can change is ${earliest}.`,
      );
    }
    // Before the start agents may still be missing: validate() checks everything then.
    if (this.runtime.status !== "idle") this.checkWorld(scheduled);
    this.ids.add(scheduled.id);
    this.pending.set(scheduled.id, scheduled);
  }

  /** Loads the rule files and fails if an intervention could not be applied in this world. */
  async validate(rules: RulesContext): Promise<void> {
    let inForce = rules;
    for (const intervention of this.inOrder()) {
      this.checkWorld(intervention);
      const loaded = await loadRules(intervention);
      this.pending.set(loaded.id, loaded);
      inForce = patchRules(inForce, loaded);
    }
  }

  /** Applies what is due. Ends the run with an error if something cannot be applied. */
  async applyDue(tick: number): Promise<void> {
    // One declared from outside while the recorded run was going on is not in the program.
    for (const recorded of this.runtime.replay?.interventions() ?? []) {
      if (!this.ids.has(recorded.id)) this.pending.set(recorded.id, recorded);
      this.ids.add(recorded.id);
    }
    for (;;) {
      const next = this.inOrder().find((intervention) => intervention.atTick <= tick);
      if (!next) break;
      this.pending.delete(next.id);
      try {
        const record = await this.apply(next, tick);
        this.logEvent("intervention:applied", "world", record);
        await this.runtime.pluginRegistry.runHook("onInterventionApplied", record, this.runtime.context);
      } catch (error) {
        this.logEvent("intervention:failed", "world", {
          interventionId: next.id,
          error: error instanceof Error ? error.message : String(error),
        });
        this.runtime.status = "stopped";
        throw error;
      }
    }
    this.lastPhase = tick;
  }

  private inOrder(): Scheduled[] {
    return [...this.pending.values()].sort((a, b) => a.atTick - b.atTick);
  }

  private checkWorld(intervention: Scheduled): void {
    const { maxTicks } = this.runtime.config;
    if (maxTicks != null && intervention.atTick > maxTicks) {
      throw new Error(
        `Intervention "${intervention.id}" is set for tick ${intervention.atTick}, but the run ends at tick ${maxTicks}.`,
      );
    }
    const persons = new Set(
      this.runtime.pendingAgentConfigs.filter((agent) => agent.role === "person").map((agent) => agent.id),
    );
    const unknown = (intervention.privateMessage?.to ?? []).filter((id) => !persons.has(id));
    if (unknown.length > 0) {
      throw new Error(`Intervention "${intervention.id}" is addressed to unknown person agents: ${unknown.join(", ")}.`);
    }
    this.checkEntities(intervention);
  }

  private checkEntities({ id, entityState }: WorldIntervention): void {
    const unknown = Object.keys(entityState ?? {}).filter((entity) => !this.runtime.entityRegistry.get(entity));
    if (unknown.length > 0) {
      throw new Error(`Intervention "${id}" changes entities that do not exist: ${unknown.join(", ")}.`);
    }
  }

  private changeEntities(changes: Record<string, EntityState>): NonNullable<InterventionRecord["entityState"]> {
    return Object.entries(changes).map(([entityId, after]) => {
      const entity = this.runtime.entityRegistry.get(entityId)!;
      const current = entity.state ?? {};
      entity.state = { ...current, ...after };
      const before = Object.fromEntries(Object.keys(after).filter((key) => key in current).map((key) => [key, current[key]]));
      return { entityId, before, after };
    });
  }

  private async apply(scheduled: Scheduled, tick: number): Promise<InterventionRecord> {
    // Everything that can fail comes first, so that a failure leaves the world unchanged.
    const intervention = await loadRules(scheduled);
    // An entity may have been removed since the start.
    this.checkEntities(intervention);
    const { privateMessage, publicEvent, entityState, rulesPatch } = intervention;
    const rules = rulesPatch ? patchRules(this.runtime.rulesContext!, intervention) : undefined;
    const stimulus = publicEvent?.channel && this.runtime.perceptionEnabled
      ? await this.runtime.pluginRegistry.runStimulusEmitHooks(
          eventStimulus(publicEvent, publicEvent.channel, intervention.id, tick),
          this.runtime.context,
        )
      : undefined;

    this.runtime.journal?.record("intervention", { facts: { interventionId: intervention.id }, content: { intervention } });
    const record: InterventionRecord = {
      interventionId: intervention.id,
      tick,
      ...(intervention.cause ? { cause: intervention.cause } : {}),
    };
    if (entityState) record.entityState = this.changeEntities(entityState);
    if (rules) {
      this.runtime.rulesContext = rules;
      if (this.runtime.journal) recordRules(this.runtime.journal, rules);
      record.rulesPatch = {
        added: (rulesPatch!.add ?? []).map((rule) => rule.id),
        removed: [...(rulesPatch!.remove ?? [])],
      };
      await this.runtime.pluginRegistry.runHook("onRulesLoaded", rules);
    }
    if (privateMessage) record.privateMessage = this.sendPrivately(privateMessage, intervention.id, tick);
    if (publicEvent) {
      record.publicEvent = {
        text: publicEvent.text,
        recipients: stimulus === undefined
          ? this.tellEveryone(publicEvent, intervention.id, tick)
          : stimulus ? this.emit(stimulus) : [],
        cancelled: stimulus === null,
      };
    }
    return record;
  }

  private sendPrivately(
    message: InterventionMessage,
    interventionId: string,
    tick: number,
  ): NonNullable<InterventionRecord["privateMessage"]> {
    const present = new Set(this.presentPersons());
    const to = [...new Set(message.to)];
    const recipients = to.filter((id) => present.has(id));
    for (const recipient of recipients) {
      this.runtime.messageBus.publish({
        id: createMessageId(),
        from: message.from ?? "world",
        to: recipient,
        type: "system",
        content: message.text,
        tick,
        metadata: { channel: "direct", interventionId },
      });
    }
    return { recipients, unreachable: to.filter((id) => !present.has(id)) };
  }

  private tellEveryone(event: InterventionEvent, interventionId: string, tick: number): string[] {
    this.runtime.messageBus.broadcast({
      id: createMessageId(),
      from: event.from ?? "world",
      type: "system",
      content: event.text,
      tick,
      metadata: { interventionId },
    });
    return this.presentPersons();
  }

  private emit(stimulus: Stimulus): string[] {
    this.runtime.stimulusBus.publish(stimulus);
    const { perceptionEngine, stimulusBus } = this.runtime;
    return this.presentPersons().filter((id) =>
      perceptionEngine.perceiveFor(id, stimulusBus, stimulus.tick)
        .some((percept) => percept.stimulus.id === stimulus.id));
  }

  private presentPersons(): string[] {
    return this.runtime.personAgents.filter((agent) => agent.status !== "stopped").map((agent) => agent.id);
  }
}

function eventStimulus(
  event: InterventionEvent,
  channel: NonNullable<InterventionEvent["channel"]>,
  interventionId: string,
  tick: number,
): Stimulus {
  return {
    id: createStimulusId(),
    kind: "event",
    channel,
    source: { kind: "world", id: event.from ?? "world" },
    tick,
    intensity: event.intensity ?? 1,
    payload: event.text,
    ...(event.position ? { position: event.position } : {}),
    ...(event.rangeKm != null ? { rangeKm: event.rangeKm } : {}),
    metadata: { interventionId },
  };
}

/** Moves the rules found in the files of the patch into `add`. */
async function loadRules(intervention: Scheduled): Promise<Scheduled> {
  const files = intervention.rulesPatch?.json;
  if (!files?.length) return intervention;
  const sets = await Promise.all(files.map((file) => parseJsonRules(file)));
  const add = [...(intervention.rulesPatch!.add ?? []), ...sets.flatMap((set) => set.rules)];
  return { ...intervention, rulesPatch: { remove: intervention.rulesPatch!.remove, add } };
}

function patchRules(current: RulesContext, intervention: WorldIntervention): RulesContext {
  const { add = [], remove = [] } = intervention.rulesPatch ?? {};
  const inForce = new Set(current.ruleSets.flatMap((set) => set.rules.map((rule) => rule.id)));
  for (const id of remove) {
    if (!inForce.delete(id)) {
      throw new Error(`Intervention "${intervention.id}" removes rule "${id}", which is not in force.`);
    }
  }
  for (const { id } of add) {
    if (inForce.has(id)) {
      throw new Error(`Intervention "${intervention.id}" adds rule "${id}", which is already in force.`);
    }
    inForce.add(id);
  }
  const kept = current.ruleSets.map((set) => ({
    ...set,
    rules: set.rules.filter((rule: Rule) => !remove.includes(rule.id)),
  }));
  if (add.length > 0) {
    kept.push({
      version: "1.0",
      name: `intervention:${intervention.id}`,
      rules: add,
      source: "json",
      loadedAt: worldNow(),
    });
  }
  return buildRulesContext(kept);
}
