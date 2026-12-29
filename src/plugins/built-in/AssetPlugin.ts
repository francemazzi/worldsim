import type { WorldSimPlugin, AgentTool } from "../../types/PluginTypes.js";
import type { WorldContext } from "../../types/WorldTypes.js";
import type { AssetStore, Venue } from "../../types/AssetTypes.js";
import { DEFAULT_LOCALE, perLocale } from "../../prompts/locale.js";
import type { Locale } from "../../types/LocaleTypes.js";
import { assetTexts } from "./locales/assets.js";

export interface AssetPluginOptions {
  assetStore: AssetStore;
}

function buildTools(store: AssetStore, locale: Locale): AgentTool[] {
  const t = assetTexts[locale];
  const { keys: k } = t;
  const conditionLabel = (c: number): string => t.conditions[c > 0.8 ? 4 : c > 0.6 ? 3 : c > 0.4 ? 2 : c > 0.2 ? 1 : 0]!;

  /** The resource to consume, or why that is not possible. */
  const findResource = async (assetId: string, amount: number) => {
    const asset = await store.getAsset(assetId);
    if (!asset) return { problem: t.noResource(assetId) };
    if (asset.quantity == null) return { problem: t.notConsumable(asset.name) };
    if (asset.quantity < amount) return { problem: t.notEnough(asset.name, asset.quantity, amount) };
    return { asset };
  };

  return [
    {
      name: "check_my_assets",
      effect: "read",
      description: t.checkMyAssets,
      inputSchema: {
        type: "object",
        properties: {
          includeFamily: {
            type: "boolean",
            description: t.includeFamily,
          },
          includeCommunity: {
            type: "boolean",
            description: t.includeCommunity,
          },
        },
        required: [],
      },
      async execute(input: unknown, ctx: WorldContext) {
        const { includeFamily, includeCommunity } = input as {
          includeFamily?: boolean;
          includeCommunity?: boolean;
        };
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";

        const personal = await store.getAgentAssets(agentId);

        let familyAssets: { household: string; assets: typeof personal } | undefined;
        if (includeFamily !== false) {
          const household = await store.getAgentHousehold(agentId);
          if (household) {
            const hAssets = await store.getHouseholdAssets(household.id);
            familyAssets = { household: household.name, assets: hAssets };
          }
        }

        let community: typeof personal | undefined;
        if (includeCommunity) {
          community = await store.getCommunityAssets();
        }

        return {
          [k.personal]: personal.map((a) => ({
            [k.name]: a.name,
            [k.type]: a.type,
            ...(a.quantity != null ? { [k.quantity]: a.quantity } : {}),
            ...(a.value != null ? { [k.value]: t.money(a.value) } : {}),
            ...(a.condition != null ? { [k.condition]: conditionLabel(a.condition) } : {}),
            ...(a.description ? { [k.description]: a.description } : {}),
          })),
          ...(familyAssets ? {
            [k.family]: {
              [k.name]: familyAssets.household,
              [k.property]: familyAssets.assets.map((a) => ({
                [k.name]: a.name,
                [k.type]: a.type,
                ...(a.value != null ? { [k.value]: t.money(a.value) } : {}),
              })),
            },
          } : {}),
          ...(community ? {
            [k.community]: community.map((a) => ({
              [k.name]: a.name,
              [k.type]: a.type,
              ...(a.condition != null ? { [k.condition]: conditionLabel(a.condition) } : {}),
            })),
          } : {}),
        };
      },
    },

    {
      name: "check_venues",
      effect: "read",
      description: t.checkVenues,
      inputSchema: {
        type: "object",
        properties: {
          venueType: {
            type: "string",
            enum: ["bar", "restaurant", "office", "shop", "gym", "park", "church", "school", "home", "event_space"],
            description: t.venueType,
          },
        },
        required: [],
      },
      async execute(input: unknown, _ctx: WorldContext) {
        const { venueType } = input as { venueType?: string };
        const venues = await store.getVenues(
          venueType ? { venueType: venueType as Venue["venueType"] } : undefined,
        );

        return {
          [k.places]: venues.map((v) => ({
            id: v.id,
            [k.name]: v.name,
            [k.type]: v.venueType,
            [k.owner]: v.owner,
            ...(v.capacity ? { [k.capacity]: v.capacity } : {}),
            ...(v.openHours ? { [k.hours]: v.openHours } : {}),
            [k.present]: v.currentVisitors?.length ?? 0,
          })),
        };
      },
    },

    {
      name: "go_to_venue",
      effect: "simulated-write",
      description: t.goToVenue,
      inputSchema: {
        type: "object",
        properties: {
          venueId: { type: "string", description: t.venueId },
        },
        required: ["venueId"],
      },
      async execute(input: unknown, ctx: WorldContext) {
        const { venueId } = input as { venueId: string };
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";

        const venue = await store.getAsset(venueId);
        if (!venue || venue.type !== "venue") {
          return { [k.error]: t.noVenue(venueId) };
        }
        const v = venue as Venue;

        // Check capacity
        const visitors = v.currentVisitors ?? [];
        if (v.capacity && visitors.length >= v.capacity) {
          return { [k.error]: t.fullVenue(v.name, v.capacity) };
        }

        // Leave current venue first
        await store.leaveAllVenues(agentId);
        // Enter new venue
        await store.enterVenue(venueId, agentId);

        const updatedVisitors = await store.getVenueVisitors(venueId);
        const others = updatedVisitors.filter((id) => id !== agentId);

        return {
          [k.arrivedAt]: v.name,
          [k.type]: v.venueType,
          [k.people]: others.length > 0 ? others : t.nobody,
          [k.note]: t.arrived(v.name, others.length),
        };
      },
    },

    {
      name: "leave_venue",
      effect: "simulated-write",
      description: t.leaveVenue,
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
      },
      async execute(_input: unknown, ctx: WorldContext) {
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";
        const currentVenue = await store.getAgentCurrentVenue(agentId);

        if (!currentVenue) {
          return { [k.note]: t.nowhere };
        }

        await store.leaveAllVenues(agentId);
        return { [k.left]: currentVenue.name, [k.note]: t.leftVenue(currentVenue.name) };
      },
    },

    {
      name: "who_is_here",
      effect: "read",
      description: t.whoIsHere,
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
      },
      async execute(_input: unknown, ctx: WorldContext) {
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";
        const currentVenue = await store.getAgentCurrentVenue(agentId);

        if (!currentVenue) {
          return { [k.note]: t.nowhereHint };
        }

        const visitors = await store.getVenueVisitors(currentVenue.id);
        const others = visitors.filter((id) => id !== agentId);

        return {
          [k.place]: currentVenue.name,
          [k.type]: currentVenue.venueType,
          [k.people]: others.length > 0 ? others : t.nobody,
          [k.total]: others.length,
        };
      },
    },

    {
      name: "use_resource",
      effect: "simulated-write",
      description: t.useResource,
      inputSchema: {
        type: "object",
        properties: {
          assetId: { type: "string", description: t.assetId },
          amount: { type: "number", description: t.amount },
        },
        required: ["assetId", "amount"],
      },
      async validate(input: unknown) {
        const { assetId, amount } = input as { assetId: string; amount: number };
        return (await findResource(assetId, amount)).problem;
      },
      async execute(input: unknown, _ctx: WorldContext) {
        const { assetId, amount } = input as { assetId: string; amount: number };
        const { asset, problem } = await findResource(assetId, amount);
        if (!asset) return { [k.error]: problem };

        const result = await store.consumeResource(assetId, amount);
        return {
          [k.resource]: asset.name,
          [k.used]: amount,
          [k.remaining]: result.remaining,
          [k.note]: result.remaining < 20
            ? t.runningOut(asset.name, result.remaining)
            : t.usedSome(asset.name, amount, result.remaining),
        };
      },
    },
  ];
}

export class AssetPlugin implements WorldSimPlugin {
  readonly name = "assets";
  readonly version = "1.0.0";
  readonly parallel = true;

  /** The tools in the language of the world. */
  readonly toolsIn: (locale: Locale) => AgentTool[];

  constructor(options: AssetPluginOptions) {
    this.toolsIn = perLocale((locale) => buildTools(options.assetStore, locale));
  }

  get tools(): AgentTool[] {
    return this.toolsIn(DEFAULT_LOCALE);
  }
}
