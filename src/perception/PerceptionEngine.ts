import type { GeoLocation } from "../types/LocationTypes.js";
import type {
  Percept,
  PerceptionFilter,
  SenseConfig,
} from "../types/PerceptionTypes.js";
import type {
  PerceptionChannel,
  Stimulus,
  StimulusSource,
} from "../types/StimulusTypes.js";
import { distanceKm, type LocationIndex } from "../location/LocationIndex.js";
import { understands } from "./intelligibility.js";
import type { StimulusBus } from "./StimulusBus.js";

/**
 * Resolver hook the engine uses to find a non-agent entity's current
 * position. Plugged in by the EntityRegistry once Phase 5 lands; until
 * then a no-op resolver is used (entities have no position).
 */
export type EntityPositionResolver = (entityId: string) => GeoLocation | undefined;

export interface PerceptionEngineDeps {
  locationIndex?: LocationIndex | undefined;
  /**
   * Senses applied to perceivers that don't declare their own.
   */
  defaultSenses?: SenseConfig[] | undefined;
  resolveEntityPosition?: EntityPositionResolver | undefined;
}

interface RegisteredPerceiver {
  id: string;
  kind: "agent" | "entity";
  senses: Map<PerceptionChannel, SenseConfig>;
  /** Registration order, which is also the order of the results. */
  order: number;
}

/** The perceivers of a channel, split by how to find the ones a stimulus may reach. */
interface ChannelPerceivers {
  all: RegisteredPerceiver[];
  /** Found through the grid: agents whose radius is at most `reachKm`. */
  near: Map<string, RegisteredPerceiver>;
  reachKm: number;
  /** Evaluated every time: entities, and agents that sense much farther than the others. */
  always: RegisteredPerceiver[];
  /** Of `near`, how many have no position, for a version of the location index. */
  unplaced?: { version: number; count: number };
}

/** Below this, cells cost more than they save. */
const MIN_CELL_SIZE_KM = 0.01;

/** A radius over this many times the median is left out of the grid search. */
const WIDE_RADIUS_FACTOR = 4;

interface Reception {
  received: Map<string, Percept>;
  /** Why the others missed it. */
  reasons: Set<PerceptionDropReason>;
  /** Those with the right sense who were near enough to be considered, by why they missed it. */
  missed: Map<PerceptionDropReason, string[]>;
}

/** The recorded percepts of one tick, by perceiver. */
interface Inboxes {
  /** How many stimuli of the tick are here. More can come until it ends. */
  read: number;
  byPerceiver: Map<string, Percept[]>;
}

export type PerceptionDropReason =
  | "no_perceivers"
  | "no_matching_sense"
  | "no_location"
  | "no_source_location"
  | "out_of_range"
  | "below_floor"
  | "filtered";

export interface PerceptionReceptionStats {
  received: number;
  /** Only the reasons that occurred. */
  drops: Partial<Record<PerceptionDropReason, number>>;
}

type PerceptionOutcome =
  | { percept: Percept; reason?: undefined }
  | { percept?: undefined; reason: PerceptionDropReason };

/**
 * Which reason explains a stimulus nobody received, when perceivers missed it
 * for different ones: missing configuration first.
 */
const DROP_REASON_PRIORITY: PerceptionDropReason[] = [
  "no_location",
  "no_source_location",
  "out_of_range",
  "below_floor",
  "filtered",
  "no_matching_sense",
];

/**
 * Stateless-ish engine that turns the per-tick stimulus stream into a
 * per-perceiver percept stream. Holds a small registry of perceivers (id +
 * senses) and runs the channel rules at query time.
 *
 * Design notes
 * ────────────
 *  - Channels that bypass physics (`signal`, `event`) are delivered to every
 *    perceiver that has a matching sense, regardless of distance.
 *  - Sound/sight/smell/touch use simple linear attenuation:
 *      `perceived = sourceIntensity * sensitivity * (1 - distance/range)`
 *    This is realistic enough for narrative simulations and avoids tuning a
 *    full inverse-square model. Plugins can override via `PerceptionFilter`.
 *  - `language` is a *modifier*: it does not deliver new percepts, it just
 *    upgrades `speech` percepts already coming through `sound` to be
 *    intelligible.
 *  - Optional `LineOfSightProvider` plugins (Phase 6) can hook in by
 *    registering a `PerceptionFilter`.
 */
export class PerceptionEngine {
  private readonly perceivers: Map<string, RegisteredPerceiver> = new Map();
  private readonly filters: PerceptionFilter[] = [];
  /**
   * Who received each stimulus, decided when it was emitted. Entries go away
   * with the stimulus, when the bus evicts it.
   */
  private readonly receipts: WeakMap<Stimulus, Reception> = new WeakMap();
  private readonly inboxes: WeakMap<Stimulus[], Inboxes> = new WeakMap();
  private readonly channels: Map<PerceptionChannel, ChannelPerceivers> = new Map();
  private nextOrder = 0;
  /** What each receiver got of a stimulus after the delivery hooks. */
  private readonly deliveries: WeakMap<Stimulus, Map<string, Promise<Percept[]>>> = new WeakMap();
  private receivedCount = 0;
  private readonly dropCounts: Map<PerceptionDropReason, number> = new Map();

  constructor(private readonly deps: PerceptionEngineDeps = {}) {}

  // ── Registration ─────────────────────────────────────────────────

  /**
   * Omitting `senses` applies the default ones. An empty list is a choice: the
   * agent perceives nothing.
   */
  registerAgent(agentId: string, senses?: SenseConfig[]): void {
    const effective = senses ?? this.deps.defaultSenses ?? [];
    this.register(agentId, "agent", effective);
  }

  registerEntity(entityId: string, senses?: SenseConfig[]): void {
    if (!senses || senses.length === 0) return;
    this.register(entityId, "entity", senses);
  }

  unregister(id: string): void {
    this.perceivers.delete(id);
    this.channels.clear();
  }

  private register(id: string, kind: RegisteredPerceiver["kind"], senses: SenseConfig[]): void {
    const order = this.perceivers.get(id)?.order ?? this.nextOrder++;
    this.perceivers.set(id, { id, kind, senses: new Map(senses.map((s) => [s.channel, s])), order });
    this.channels.clear();
  }

  /**
   * The cell size that suits the senses of the registered agents: the median
   * of their radii, in km. Undefined when none is limited.
   */
  suggestCellSizeKm(): number | undefined {
    const radii = [...this.perceivers.values()].flatMap(({ senses }) =>
      [...senses.values()]
        .filter((sense) => !isPhysicsBypassChannel(sense.channel) && Number.isFinite(sense.radiusKm))
        .map((sense) => sense.radiusKm!));
    return radii.length > 0 ? Math.max(median(radii), MIN_CELL_SIZE_KM) : undefined;
  }

  hasPerceiver(id: string): boolean {
    return this.perceivers.has(id);
  }

  /** The languages the agent understands, its own first. Empty when it declares none. */
  getLanguages(id: string): string[] {
    return this.perceivers.get(id)?.senses.get("language")?.languages ?? [];
  }

  getPerceiverIds(): string[] {
    return [...this.perceivers.keys()];
  }

  /**
   * Adds a global filter that runs on every percept *after* attenuation but
   * *before* the result is returned to the caller. Returning `false` drops
   * the percept entirely. Useful for line-of-sight / occlusion plugins.
   */
  addFilter(filter: PerceptionFilter): () => void {
    this.filters.push(filter);
    return () => {
      const idx = this.filters.indexOf(filter);
      if (idx >= 0) this.filters.splice(idx, 1);
    };
  }

  // ── Reception ────────────────────────────────────────────────────

  /**
   * Fixes who receives the stimulus, with the positions, senses and filters of
   * this moment. Later queries return this result, so an agent that walks away
   * keeps what it heard and one that arrives later does not hear it.
   * Has no effect on a stimulus already recorded.
   */
  recordReception(stim: Stimulus): void {
    if (!this.receipts.has(stim)) this.receipts.set(stim, this.receive(stim));
  }

  /**
   * The percepts of one stimulus, by perceiver, in registration order: the
   * recorded ones or those computed now. The other stimuli are not read, so
   * the cost of an utterance does not depend on how many came before it.
   */
  perceiveStimulus(stim: Stimulus): Map<string, Percept> {
    const { received } = this.receipts.get(stim) ?? this.receive(stim);
    return new Map([...received].map(([id, percept]) => [id, { ...percept }]));
  }

  /**
   * Who had the right sense and missed a recorded stimulus, by reason. Those that the grid left out
   * are not here: they are too far, or have no position.
   */
  missedBy(stim: Stimulus): Partial<Record<PerceptionDropReason, string[]>> {
    return Object.fromEntries(this.receipts.get(stim)?.missed ?? []);
  }

  /**
   * Applies the delivery hooks to a percept, once for each perceiver and
   * stimulus: later calls get the first result, whoever asks.
   */
  async deliverOnce(
    perceiverId: string,
    percept: Percept,
    applyHooks: (percepts: Percept[]) => Promise<Percept[]>,
  ): Promise<Percept[]> {
    let byPerceiver = this.deliveries.get(percept.stimulus);
    if (!byPerceiver) this.deliveries.set(percept.stimulus, byPerceiver = new Map());
    let delivered = byPerceiver.get(perceiverId);
    if (!delivered) byPerceiver.set(perceiverId, delivered = applyHooks([percept]));
    return (await delivered).map((p) => ({ ...p }));
  }

  /** The agent received the stimulus, and no delivery hook took it away. */
  async wasDelivered(agentId: string, stim: Stimulus): Promise<boolean> {
    if (!this.receipts.get(stim)?.received.has(agentId)) return false;
    const delivered = await this.deliveries.get(stim)?.get(agentId);
    return delivered === undefined || delivered.length > 0;
  }

  private receive(stim: Stimulus): Reception {
    const received = new Map<string, Percept>();
    const reasons = new Set<PerceptionDropReason>();
    const missedBy = new Map<PerceptionDropReason, string[]>();
    const drop = (reason: PerceptionDropReason, count = 1): void => {
      if (count <= 0) return;
      reasons.add(reason);
      this.dropCounts.set(reason, (this.dropCounts.get(reason) ?? 0) + count);
    };

    const channel = this.perceiversOf(stim.channel);
    const candidates = this.candidates(stim, channel);
    let evaluated = 0;
    for (const perceiver of candidates) {
      if (perceiver.id === stim.source.id) continue;
      evaluated += 1;
      const { percept, reason } = this.evaluate(perceiver, stim);
      if (percept) received.set(perceiver.id, percept);
      else {
        drop(reason);
        missedBy.set(reason, [...missedBy.get(reason) ?? [], perceiver.id]);
      }
    }
    this.receivedCount += received.size;

    const emitter = this.perceivers.get(stim.source.id);
    const emitterHasSense = emitter?.senses.has(stim.channel) ? 1 : 0;
    const missed = channel.all.length - emitterHasSense - evaluated;
    if (missed > 0) {
      // The grid left these out: they have no position, or are too far.
      const emitterUnplaced = emitterHasSense
        && channel.near.has(emitter!.id)
        && !this.deps.locationIndex!.getLocation(emitter!.id) ? 1 : 0;
      const noLocation = this.countUnplaced(channel) - emitterUnplaced;
      drop("no_location", noLocation);
      drop("out_of_range", missed - noLocation);
    }
    drop("no_matching_sense", this.perceivers.size - (emitter ? 1 : 0) - (channel.all.length - emitterHasSense));
    return { received, reasons, missed: missedBy };
  }

  /** The perceivers a stimulus may reach, in registration order. Never leaves out one it does. */
  private candidates(stim: Stimulus, { all, near, always, reachKm }: ChannelPerceivers): RegisteredPerceiver[] {
    const index = this.deps.locationIndex;
    if (!index || near.size === 0 || isPhysicsBypassChannel(stim.channel)) return all;
    const position = this.resolveSourcePosition(stim);
    if (!position) return all;

    const ids = index.candidates(position, Math.min(stim.rangeKm ?? Infinity, reachKm));
    // In a crowd the order costs more than checking a few agents who are too far.
    if (ids.length * 2 > all.length) return all;
    const found = [...always];
    for (const id of ids) {
      const perceiver = near.get(id);
      if (perceiver) found.push(perceiver);
    }
    return found.sort((a, b) => a.order - b.order);
  }

  private perceiversOf(name: PerceptionChannel): ChannelPerceivers {
    let channel = this.channels.get(name);
    if (!channel) {
      const all = [...this.perceivers.values()]
        .filter(({ senses }) => senses.has(name))
        .sort((a, b) => a.order - b.order);
      const radius = (p: RegisteredPerceiver): number =>
        p.kind === "agent" ? p.senses.get(name)!.radiusKm ?? Infinity : Infinity;
      const limited = all.map(radius).filter(Number.isFinite);
      const widest = limited.length > 0 ? median(limited) * WIDE_RADIUS_FACTOR : 0;
      const near = all.filter((p) => radius(p) <= widest);
      channel = {
        all,
        near: new Map(near.map((p) => [p.id, p])),
        reachKm: near.reduce((max, p) => Math.max(max, radius(p)), 0),
        always: all.filter((p) => !(radius(p) <= widest)),
      };
      this.channels.set(name, channel);
    }
    return channel;
  }

  private countUnplaced(channel: ChannelPerceivers): number {
    const index = this.deps.locationIndex!;
    if (channel.unplaced?.version !== index.membershipVersion) {
      let count = 0;
      for (const id of channel.near.keys()) if (!index.getLocation(id)) count += 1;
      channel.unplaced = { version: index.membershipVersion, count };
    }
    return channel.unplaced.count;
  }

  // ── Querying ─────────────────────────────────────────────────────

  /**
   * Returns the percepts of a single agent for a given tick: the recorded ones
   * or, for a stimulus without a record, those computed with current positions.
   * Self-emitted stimuli are filtered out.
   */
  perceiveFor(agentId: string, bus: StimulusBus, tick: number): Percept[] {
    const perceiver = this.perceivers.get(agentId);
    if (!perceiver) return [];
    const stimuli = bus.getForTick(tick);
    const inboxes = this.recordedInboxes(stimuli);
    if (!inboxes) return this.computePercepts(perceiver, stimuli);
    return (inboxes.get(agentId) ?? []).map((percept) => ({ ...percept }));
  }

  /**
   * Bulk variant: percepts for every registered perceiver. Reads the whole
   * tick: for a stimulus just published use {@link perceiveStimulus}.
   */
  perceiveAll(bus: StimulusBus, tick: number): Map<string, Percept[]> {
    const result = new Map<string, Percept[]>();
    const stimuli = bus.getForTick(tick);
    for (const perceiver of this.perceivers.values()) {
      const percepts = this.computePercepts(perceiver, stimuli);
      if (percepts.length > 0) result.set(perceiver.id, percepts);
    }
    return result;
  }

  /**
   * Explains why a stimulus did not reach any perceiver. This is used only
   * for strict-mode diagnostics; normal delivery still goes through
   * `perceiveFor` / `perceiveAll`.
   */
  explainUndelivered(
    stim: Stimulus,
    excludePerceiverId?: string | undefined,
  ): PerceptionDropReason {
    const perceivers = [...this.perceivers.values()]
      .filter((p) => p.id !== excludePerceiverId && p.id !== stim.source.id);
    if (perceivers.length === 0) return "no_perceivers";

    const recorded = this.receipts.get(stim);
    const reasons = recorded?.reasons ?? new Set<PerceptionDropReason>();
    if (!recorded) {
      for (const perceiver of perceivers) {
        const { reason } = this.evaluate(perceiver, stim);
        if (reason) reasons.add(reason);
      }
    }
    // Someone got it, and a delivery hook took it away.
    if (recorded && recorded.received.size > 0) return "filtered";
    return DROP_REASON_PRIORITY.find((reason) => reasons.has(reason)) ?? "filtered";
  }

  /**
   * Outcomes since the engine was created, one per perceiver and stimulus
   * published while the world runs: `received`, or the reason it was dropped.
   * The emitter does not count as a perceiver of its own stimulus.
   */
  getReceptionStats(): PerceptionReceptionStats {
    return { received: this.receivedCount, drops: Object.fromEntries(this.dropCounts) };
  }

  // ── Internals ────────────────────────────────────────────────────

  /**
   * Each stimulus is read once for the whole world, and not once for each agent. Undefined when a
   * stimulus has no record, because who gets it depends on when it is asked.
   */
  private recordedInboxes(stimuli: Stimulus[]): Map<string, Percept[]> | undefined {
    let inboxes = this.inboxes.get(stimuli);
    if (!inboxes) this.inboxes.set(stimuli, inboxes = { read: 0, byPerceiver: new Map() });
    for (; inboxes.read < stimuli.length; inboxes.read++) {
      const reception = this.receipts.get(stimuli[inboxes.read]!);
      if (!reception) return undefined;
      for (const [id, percept] of reception.received) {
        const inbox = inboxes.byPerceiver.get(id);
        if (inbox) inbox.push(percept);
        else inboxes.byPerceiver.set(id, [percept]);
      }
    }
    return inboxes.byPerceiver;
  }

  private computePercepts(perceiver: RegisteredPerceiver, stimuli: Stimulus[]): Percept[] {
    const out: Percept[] = [];
    for (const stim of stimuli) {
      const receipts = this.receipts.get(stim);
      const percept = receipts
        ? receipts.received.get(perceiver.id)
        : this.computePercept(perceiver, stim);
      if (percept) out.push({ ...percept });
    }
    return out;
  }

  private computePercept(perceiver: RegisteredPerceiver, stim: Stimulus): Percept | undefined {
    if (stim.source.id === perceiver.id) return undefined;
    return this.evaluate(perceiver, stim).percept;
  }

  /** Applies the channel rules, giving either a percept or why there is none. */
  private evaluate(perceiver: RegisteredPerceiver, stim: Stimulus): PerceptionOutcome {
    const sense = perceiver.senses.get(stim.channel);
    if (!sense) return { reason: "no_matching_sense" };

    const { distance, reason } = this.computeDistance(stim, perceiver);
    if (reason) return { reason };

    const range = effectiveRange(stim, sense);
    const physicsBypass = isPhysicsBypassChannel(stim.channel);
    if (!physicsBypass && !(distance <= range)) return { reason: "out_of_range" };

    const sensitivity = sense.sensitivity ?? 1;
    const attenuation = physicsBypass
      ? 1
      : Math.max(0, 1 - distance / Math.max(range, Number.EPSILON));
    const perceivedIntensity = clamp01(stim.intensity * sensitivity * attenuation);
    if (perceivedIntensity < (sense.perceptionFloor ?? 0)) return { reason: "below_floor" };

    const intelligibility = computeIntelligibility(stim, perceiver.senses.get("language"));
    const percept: Percept = {
      stimulus: stim,
      via: stim.channel,
      distanceKm: physicsBypass ? 0 : distance,
      perceivedIntensity,
      ...(intelligibility != null ? { intelligibility } : {}),
      tick: stim.tick,
    };
    return this.filters.every((filter) => filter(percept, perceiver.id))
      ? { percept }
      : { reason: "filtered" };
  }

  private computeDistance(
    stim: Stimulus,
    perceiver: RegisteredPerceiver,
  ): { distance: number; reason?: "no_location" | "no_source_location" | undefined } {
    if (isPhysicsBypassChannel(stim.channel)) return { distance: 0 };
    const idx = this.deps.locationIndex;
    // No spatial index → world has no geography. Treat all perceivers as
    // co-located (distance 0) so perception still works in pure-relational
    // simulations.
    if (!idx) return { distance: 0 };
    const perceiverLoc = idx.getLocation(perceiver.id)
      ?? (perceiver.kind === "entity" ? this.deps.resolveEntityPosition?.(perceiver.id) : undefined);
    if (!perceiverLoc) return { distance: Infinity, reason: "no_location" };
    const sourceLoc = this.resolveSourcePosition(stim);
    if (!sourceLoc) return { distance: Infinity, reason: "no_source_location" };
    return { distance: distanceKm(sourceLoc, perceiverLoc) };
  }

  private resolveSourcePosition(stim: Stimulus): GeoLocation | undefined {
    if (stim.position) return stim.position;
    return resolveSourcePosition(
      stim.source,
      this.deps.locationIndex,
      this.deps.resolveEntityPosition,
    );
  }
}

// ── Helpers ────────────────────────────────────────────────────────

/** The stimulus travels only so far, and the receiver senses only so far. */
function effectiveRange(stim: Stimulus, sense: SenseConfig): number {
  return Math.min(stim.rangeKm ?? Infinity, sense.radiusKm ?? Infinity);
}

function isPhysicsBypassChannel(channel: PerceptionChannel): boolean {
  return channel === "signal" || channel === "event";
}

function computeIntelligibility(
  stim: Stimulus,
  languageSense: SenseConfig | undefined,
): number | undefined {
  if (stim.kind !== "speech") return undefined;
  if (!languageSense) return 0;
  const speechLang = (stim.metadata as Record<string, unknown> | undefined)?.["language"];
  const langs = languageSense.languages;
  if (!langs || langs.length === 0) return 1;
  if (typeof speechLang !== "string") return 1;
  return understands(langs, speechLang) ? 1 : 0;
}

function resolveSourcePosition(
  source: StimulusSource,
  locationIndex: LocationIndex | undefined,
  entityResolver: EntityPositionResolver | undefined,
): GeoLocation | undefined {
  if (source.kind === "agent") {
    return locationIndex?.getLocation(source.id);
  }
  if (source.kind === "entity") {
    return entityResolver?.(source.id);
  }
  return undefined;
}

function clamp01(value: number): number {
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}

function median(values: number[]): number {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
}
