import { worldNow } from "../../engine/worldScope.js";
import type { WorldSimPlugin, AgentTool } from "../../types/PluginTypes.js";
import type { WorldContext } from "../../types/WorldTypes.js";
import type { GeoLocation } from "../../types/LocationTypes.js";
import type { MovementRecord, MovementPluginOptions } from "../../types/MovementTypes.js";
import type { LocationIndex } from "../../location/LocationIndex.js";
import type { AssetStore, Asset } from "../../types/AssetTypes.js";
import type { AgentRegistry } from "../../agents/AgentRegistry.js";
import type { PositionProvider } from "../capabilities/PositionProvider.js";
import type {
  ConfigurablePlugin,
  PluginRuntimeContext,
} from "../capabilities/ConfigurablePlugin.js";
import {
  defaultMovementPolicy,
  type MovementPolicy,
  type MovementDecision,
  type MovementRequest,
} from "./movement/MovementPolicy.js";
import { DEFAULT_LOCALE, perLocale } from "../../prompts/locale.js";
import type { Locale } from "../../types/LocaleTypes.js";
import { movementTexts } from "./locales/movement.js";

interface PendingExternalUpdate {
  agentId: string;
  location: GeoLocation;
  timestamp: Date;
}

interface PolicyRuntime {
  policy: MovementPolicy;
  assetStore?: AssetStore | undefined;
  agentRegistry?: AgentRegistry | undefined;
}

async function evaluatePolicy(
  runtime: PolicyRuntime,
  agentId: string,
  from: GeoLocation | undefined,
  to: GeoLocation,
  tick: number,
): Promise<MovementDecision> {
  let assets: Asset[] = [];
  if (runtime.assetStore) {
    const [personal, household] = await Promise.all([
      runtime.assetStore.getAgentAssets(agentId),
      runtime.assetStore
        .getAgentHousehold(agentId)
        .then((h) => (h ? runtime.assetStore!.getHouseholdAssets(h.id) : [])),
    ]);
    assets = [...personal, ...household];
  }

  const profile = runtime.agentRegistry?.get(agentId)?.getConfig().profile;

  const req: MovementRequest = {
    agentId,
    from: from ?? null,
    to,
    distanceMeters: from ? haversineKm(from, to) * 1000 : 0,
    assets,
    ...(profile ? { profile } : {}),
    tick,
  };

  return runtime.policy(req);
}

function buildTools(
  locationIndex: LocationIndex,
  homeLocations: Map<string, GeoLocation>,
  recordMovement: (agentId: string, from: GeoLocation | undefined, to: GeoLocation, tick: number, source: MovementRecord["source"], mode?: string) => void,
  defaultRadius: number,
  runtime: PolicyRuntime,
  locale: Locale,
): AgentTool[] {
  const t = movementTexts[locale];
  const { keys: k } = t;
  return [
    {
      name: "get_my_location",
      effect: "read",
      description: t.getMyLocation,
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
      },
      async execute(_input: unknown, ctx: WorldContext) {
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";
        const loc = locationIndex.getLocation(agentId);
        if (!loc) {
          return { [k.error]: t.noPosition };
        }
        return {
          latitude: loc.latitude,
          longitude: loc.longitude,
          ...(loc.label ? { [k.place]: loc.label } : {}),
        };
      },
    },

    {
      name: "move_to_coordinates",
      effect: "simulated-write",
      description: t.moveToCoordinates,
      inputSchema: {
        type: "object",
        properties: {
          latitude: { type: "number", description: t.latitude },
          longitude: { type: "number", description: t.longitude },
          label: { type: "string", description: t.label },
        },
        required: ["latitude", "longitude"],
      },
      async execute(input: unknown, ctx: WorldContext) {
        const { latitude, longitude, label } = input as {
          latitude: number;
          longitude: number;
          label?: string;
        };
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";

        if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
          return { [k.error]: t.invalidCoordinates };
        }

        const oldLoc = locationIndex.getLocation(agentId);
        const newLoc: GeoLocation = { latitude, longitude, label };

        const decision = await evaluatePolicy(runtime, agentId, oldLoc, newLoc, ctx.tickCount);
        if (!decision.allowed) {
          return { [k.error]: decision.reason ?? t.notAllowed };
        }

        locationIndex.update(agentId, newLoc);
        recordMovement(agentId, oldLoc, newLoc, ctx.tickCount, "agent_tool", decision.mode);

        return {
          [k.moved]: true,
          ...(decision.mode ? { [k.mode]: decision.mode } : {}),
          [k.from]: oldLoc
            ? { latitude: oldLoc.latitude, longitude: oldLoc.longitude, [k.place]: oldLoc.label }
            : null,
          [k.to]: { latitude, longitude, ...(label ? { [k.place]: label } : {}) },
        };
      },
    },

    {
      name: "move_toward_agent",
      effect: "simulated-write",
      description: t.moveTowardAgent,
      inputSchema: {
        type: "object",
        properties: {
          targetAgentId: { type: "string", description: t.targetAgentId },
          stopDistanceKm: {
            type: "number",
            description: t.stopDistanceKm,
          },
        },
        required: ["targetAgentId"],
      },
      async execute(input: unknown, ctx: WorldContext) {
        const { targetAgentId, stopDistanceKm } = input as {
          targetAgentId: string;
          stopDistanceKm?: number;
        };
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";

        const targetLoc = locationIndex.getLocation(targetAgentId);
        if (!targetLoc) {
          return { [k.error]: t.noAgentPosition(targetAgentId) };
        }

        const oldLoc = locationIndex.getLocation(agentId);
        let newLoc: GeoLocation;

        const stop = stopDistanceKm ?? 0;
        if (stop > 0 && oldLoc) {
          // Interpolate: move along the line but stop at `stop` km from target
          const totalDist = haversineKm(oldLoc, targetLoc);
          if (totalDist <= stop) {
            return {
              [k.note]: t.alreadyNear(totalDist.toFixed(2), targetAgentId),
            };
          }
          const ratio = (totalDist - stop) / totalDist;
          newLoc = {
            latitude: oldLoc.latitude + (targetLoc.latitude - oldLoc.latitude) * ratio,
            longitude: oldLoc.longitude + (targetLoc.longitude - oldLoc.longitude) * ratio,
          };
        } else {
          newLoc = { latitude: targetLoc.latitude, longitude: targetLoc.longitude };
        }

        const decision = await evaluatePolicy(runtime, agentId, oldLoc, newLoc, ctx.tickCount);
        if (!decision.allowed) {
          return { [k.error]: decision.reason ?? t.notAllowed };
        }

        locationIndex.update(agentId, newLoc);
        recordMovement(agentId, oldLoc, newLoc, ctx.tickCount, "agent_tool", decision.mode);

        return {
          [k.moved]: true,
          ...(decision.mode ? { [k.mode]: decision.mode } : {}),
          [k.toward]: targetAgentId,
          [k.newPosition]: { latitude: newLoc.latitude, longitude: newLoc.longitude },
        };
      },
    },

    {
      name: "move_to_home",
      effect: "simulated-write",
      description: t.moveToHome,
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
      },
      async execute(_input: unknown, ctx: WorldContext) {
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";

        const home = homeLocations.get(agentId);
        if (!home) {
          return { [k.error]: t.noHome };
        }

        const oldLoc = locationIndex.getLocation(agentId);
        const newLoc: GeoLocation = { ...home, label: home.label ?? t.home };

        const decision = await evaluatePolicy(runtime, agentId, oldLoc, newLoc, ctx.tickCount);
        if (!decision.allowed) {
          return { [k.error]: decision.reason ?? t.notAllowed };
        }

        locationIndex.update(agentId, newLoc);
        recordMovement(agentId, oldLoc, newLoc, ctx.tickCount, "agent_tool", decision.mode);

        return {
          [k.moved]: true,
          ...(decision.mode ? { [k.mode]: decision.mode } : {}),
          [k.to]: { latitude: home.latitude, longitude: home.longitude, [k.place]: newLoc.label },
        };
      },
    },

    {
      name: "find_nearby_agents",
      effect: "read",
      description: t.findNearbyAgents,
      inputSchema: {
        type: "object",
        properties: {
          radiusKm: {
            type: "number",
            description: t.radiusKm(defaultRadius),
          },
        },
        required: [],
      },
      async execute(input: unknown, ctx: WorldContext) {
        const { radiusKm } = input as { radiusKm?: number };
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";

        const radius = radiusKm ?? defaultRadius;
        const nearby = locationIndex.findNearby(agentId, radius);

        if (nearby.length === 0) {
          return { [k.note]: t.nobodyNear(radius), [k.agents]: [] };
        }

        return {
          [k.radius]: radius,
          [k.agents]: nearby.map((n) => ({
            agentId: n.agentId,
            [k.distanceKm]: Math.round(n.distance * 100) / 100,
          })),
        };
      },
    },
  ];
}

/** Haversine distance in km between two GeoLocations. */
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

export class MovementPlugin
  implements WorldSimPlugin, PositionProvider, ConfigurablePlugin
{
  readonly name = "movement";
  readonly version = "1.0.0";
  readonly parallel = true;

  private localized!: (locale: Locale) => AgentTool[];
  private locationIndex: LocationIndex;
  private history: Map<string, MovementRecord[]> = new Map();
  private maxHistory: number;
  private defaultRadius: number;
  private homeLocations: Map<string, GeoLocation> = new Map();
  private pendingExternalUpdates: PendingExternalUpdate[] = [];
  private runtime: PolicyRuntime;
  private usesDefaultPolicy: boolean;
  private readonly walkingRadiusMeters: number | undefined;

  constructor(locationIndex: LocationIndex, options?: MovementPluginOptions) {
    this.locationIndex = locationIndex;
    this.maxHistory = options?.maxHistoryPerAgent ?? 50;
    this.defaultRadius = options?.defaultNearbyRadiusKm ?? 5;

    this.usesDefaultPolicy = options?.policy === undefined;
    this.walkingRadiusMeters = options?.walkingRadiusMeters;
    this.runtime = {
      policy: options?.policy ?? defaultMovementPolicy({ walkingRadiusMeters: this.walkingRadiusMeters }),
      assetStore: options?.assetStore,
      agentRegistry: options?.agentRegistry,
    };

    this.buildToolsForCurrentIndex();
  }

  /** Replace the active movement policy at runtime. */
  setPolicy(policy: MovementPolicy): void {
    this.runtime.policy = policy;
    this.usesDefaultPolicy = false;
  }

  /** Inject the asset store after construction (used by WorldBootstrapper). */
  setAssetStore(store: AssetStore): void {
    this.runtime.assetStore = store;
  }

  /** Inject the agent registry after construction (used by WorldBootstrapper). */
  setAgentRegistry(registry: AgentRegistry): void {
    this.runtime.agentRegistry = registry;
  }

  /** Replace the active spatial index and rebuild movement tools around it. */
  setLocationIndex(locationIndex: LocationIndex): void {
    this.locationIndex = locationIndex;
    this.buildToolsForCurrentIndex();
  }

  /**
   * ConfigurablePlugin hook: called by the engine after agents are created
   * but before the first tick. Wires this plugin with the live asset store,
   * agent registry, and any movement policy (or walking radius) configured
   * on the WorldConfig. Replaces the legacy `configureMovementPlugin` logic
   * that used to live in WorldBootstrapper with an `instanceof` check.
   */
  onRuntimeReady(ctx: PluginRuntimeContext): void {
    if (ctx.locationIndex) {
      this.setLocationIndex(ctx.locationIndex);
    }
    if (ctx.assetStore) {
      this.setAssetStore(ctx.assetStore);
    }
    this.setAgentRegistry(ctx.agentRegistry);

    if (ctx.config.movementPolicy) {
      this.setPolicy(ctx.config.movementPolicy);
    } else if (ctx.config.walkingRadiusMeters != null || this.usesDefaultPolicy) {
      this.setPolicy(defaultMovementPolicy({
        walkingRadiusMeters: ctx.config.walkingRadiusMeters ?? this.walkingRadiusMeters,
        locale: ctx.config.locale,
      }));
    }
  }

  get tools(): AgentTool[] {
    return this.toolsIn(DEFAULT_LOCALE);
  }

  /** The tools in the language of the world. */
  toolsIn(locale: Locale): AgentTool[] {
    return this.localized(locale);
  }

  // ── External API ───────────────────────────────────────────────────

  /**
   * Push a real GPS position for an agent (e.g. from a mobile device).
   * Updates the LocationIndex immediately and queues an event for the next tick.
   */
  updateRealPosition(agentId: string, latitude: number, longitude: number, label?: string): void {
    const location: GeoLocation = { latitude, longitude, label };
    const oldLoc = this.locationIndex.getLocation(agentId);
    this.locationIndex.update(agentId, location);
    this.recordMovement(agentId, oldLoc, location, -1, "external_gps");
    this.pendingExternalUpdates.push({ agentId, location, timestamp: worldNow() });
  }

  /**
   * Register a home location for an agent.
   * Call this during setup or bootstrap so `move_to_home` knows where to go.
   */
  registerHome(agentId: string, home: GeoLocation): void {
    this.homeLocations.set(agentId, home);
  }

  /** Read-only access to an agent's movement history. */
  getMovementHistory(agentId: string): readonly MovementRecord[] {
    return this.history.get(agentId) ?? [];
  }

  /** Get all pending GPS updates that haven't been processed in a tick yet. */
  getPendingExternalUpdates(): readonly PendingExternalUpdate[] {
    return this.pendingExternalUpdates;
  }

  // ── Hooks ──────────────────────────────────────────────────────────

  async onWorldTick(tick: number, _ctx: WorldContext): Promise<void> {
    // Patch tick number on external GPS records that were queued between ticks
    for (const update of this.pendingExternalUpdates) {
      const agentHistory = this.history.get(update.agentId);
      if (agentHistory) {
        const last = agentHistory[agentHistory.length - 1];
        if (last && last.tick === -1) last.tick = tick;
      }
    }
    this.pendingExternalUpdates = [];
  }

  // ── Internal ───────────────────────────────────────────────────────

  private buildToolsForCurrentIndex(): void {
    this.localized = perLocale((locale) => buildTools(
      this.locationIndex,
      this.homeLocations,
      this.recordMovement.bind(this),
      this.defaultRadius,
      this.runtime,
      locale,
    ));
  }

  private recordMovement(
    agentId: string,
    from: GeoLocation | undefined,
    to: GeoLocation,
    tick: number,
    source: MovementRecord["source"],
    mode?: string,
  ): void {
    let records = this.history.get(agentId);
    if (!records) {
      records = [];
      this.history.set(agentId, records);
    }
    records.push({
      agentId,
      from,
      to,
      tick,
      source,
      timestamp: worldNow(),
      ...(mode ? { mode } : {}),
    });
    // Ring buffer: drop oldest if over limit
    if (records.length > this.maxHistory) {
      records.splice(0, records.length - this.maxHistory);
    }
  }
}
