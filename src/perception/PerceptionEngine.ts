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
import type { LocationIndex } from "../location/LocationIndex.js";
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
  senses: SenseConfig[];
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
  private readonly receipts: WeakMap<Stimulus, Map<string, Percept>> = new WeakMap();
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
    this.perceivers.set(agentId, { id: agentId, kind: "agent", senses: effective });
  }

  registerEntity(entityId: string, senses?: SenseConfig[]): void {
    if (!senses || senses.length === 0) return;
    this.perceivers.set(entityId, { id: entityId, kind: "entity", senses });
  }

  unregister(id: string): void {
    this.perceivers.delete(id);
  }

  hasPerceiver(id: string): boolean {
    return this.perceivers.has(id);
  }

  /** The languages the agent understands, its own first. Empty when it declares none. */
  getLanguages(id: string): string[] {
    const sense = this.perceivers.get(id)?.senses.find((s) => s.channel === "language");
    return sense?.languages ?? [];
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
    const received = this.receipts.get(stim) ?? this.receive(stim);
    return new Map([...received].map(([id, percept]) => [id, { ...percept }]));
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

  private receive(stim: Stimulus): Map<string, Percept> {
    const received = new Map<string, Percept>();
    for (const perceiver of this.perceivers.values()) {
      if (perceiver.id === stim.source.id) continue;
      const { percept, reason } = this.evaluate(perceiver, stim);
      if (percept) {
        received.set(perceiver.id, percept);
        this.receivedCount += 1;
      } else {
        this.dropCounts.set(reason, (this.dropCounts.get(reason) ?? 0) + 1);
      }
    }
    return received;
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
    return this.computePercepts(perceiver, stimuli);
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

    const reasons = new Set<PerceptionDropReason>();
    for (const perceiver of perceivers) {
      const outcome = this.evaluate(perceiver, stim);
      if (outcome.reason) reasons.add(outcome.reason);
    }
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

  private computePercepts(perceiver: RegisteredPerceiver, stimuli: Stimulus[]): Percept[] {
    const out: Percept[] = [];
    for (const stim of stimuli) {
      const receipts = this.receipts.get(stim);
      const percept = receipts
        ? receipts.get(perceiver.id)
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
    const senseByChannel = indexSensesByChannel(perceiver.senses);
    const sense = senseByChannel.get(stim.channel);
    if (!sense) return { reason: "no_matching_sense" };

    const { distance, reason } = this.computeDistance(stim, perceiver.id);
    if (reason) return { reason };

    const range = effectiveRange(stim, sense);
    const physicsBypass = isPhysicsBypassChannel(stim.channel);
    if (!physicsBypass && distance > range) return { reason: "out_of_range" };

    const sensitivity = sense.sensitivity ?? 1;
    const attenuation = physicsBypass
      ? 1
      : Math.max(0, 1 - distance / Math.max(range, Number.EPSILON));
    const perceivedIntensity = clamp01(stim.intensity * sensitivity * attenuation);
    if (perceivedIntensity < (sense.perceptionFloor ?? 0)) return { reason: "below_floor" };

    const intelligibility = computeIntelligibility(stim, senseByChannel.get("language"));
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
    perceiverId: string,
  ): { distance: number; reason?: "no_location" | "no_source_location" | undefined } {
    if (isPhysicsBypassChannel(stim.channel)) return { distance: 0 };
    const idx = this.deps.locationIndex;
    // No spatial index → world has no geography. Treat all perceivers as
    // co-located (distance 0) so perception still works in pure-relational
    // simulations.
    if (!idx) return { distance: 0 };
    const perceiverLoc = idx.getLocation(perceiverId);
    if (!perceiverLoc) return { distance: Infinity, reason: "no_location" };
    const sourceLoc = this.resolveSourcePosition(stim);
    if (!sourceLoc) return { distance: Infinity, reason: "no_source_location" };
    return { distance: haversineKm(sourceLoc, perceiverLoc) };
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

function indexSensesByChannel(senses: SenseConfig[]): Map<PerceptionChannel, SenseConfig> {
  const m = new Map<PerceptionChannel, SenseConfig>();
  for (const s of senses) m.set(s.channel, s);
  return m;
}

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

function haversineKm(a: GeoLocation, b: GeoLocation): number {
  const R = 6371;
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const lat1 = toRad(a.latitude);
  const lat2 = toRad(b.latitude);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}
