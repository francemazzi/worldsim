import type { AgentTool, ConfigurablePlugin, EntityRegistry, FiniteResourcesPlugin, WorldSimPlugin } from "worldsim";

export type Policy = "equal" | "area";

export interface DayOfWeather {
  maxCelsius: number;
  minCelsius: number;
  rainMm: number;
}

/** What went in and out of the reservoir, in cubic metres. */
export interface WaterBook {
  initial: number;
  inflow: number;
  losses: number;
  withdrawn: number;
  final: number;
}

const TICKS_PER_DAY = 2;
/** One millimetre over one hectare. */
const CUBIC_METRES = 10;
/** Radiation above the atmosphere at 43.8 degrees north in mid July, as millimetres of water a day. */
const RADIATION_MM = 16.6;

/** Water that a crop loses in a day, by the Hargreaves formula, which needs only temperatures. */
export function evaporationMm({ maxCelsius, minCelsius }: DayOfWeather): number {
  const mean = (maxCelsius + minCelsius) / 2;
  return 0.0023 * RADIATION_MM * (mean + 17.8) * Math.sqrt(maxCelsius - minCelsius);
}

/** The share of each farm, in the order of `hectares`. */
export function shares(policy: Policy, water: number, hectares: number[]): number[] {
  const total = hectares.reduce((sum, value) => sum + value, 0);
  return hectares.map((value) => (policy === "equal" ? water / hectares.length : (water * value) / total));
}

/** The physical side: rain, losses, and what each farm can take. No text changes it. */
export function waterPlugin(resources: FiniteResourcesPlugin, weather: DayOfWeather[]): WorldSimPlugin & ConfigurablePlugin & { book(): WaterBook } {
  let entities: EntityRegistry;
  let day: DayOfWeather;
  const totals = { initial: 0, inflow: 0, losses: 0, withdrawn: 0 };
  const irrigatedAt = new Map<string, number>();
  const fields = () => [...entities.values()].filter(({ kind }) => kind === "field").sort((a, b) => a.id.localeCompare(b.id));
  const number = (entity: { state?: Record<string, unknown> | undefined }, key: string): number => Number(entity.state?.[key] ?? 0);

  const irrigate: AgentTool = {
    name: "irrigate",
    description: "Opens the gate of your field for this half day. You get what the crop needs, up to your share and to what is left.",
    effect: "simulated-write",
    inputSchema: { type: "object", properties: {} },
    async execute(_input, { tickCount, metadata }) {
      const farm = String(metadata["currentAgentId"]);
      const field = fields().find(({ state }) => state?.["farm"] === farm);
      if (!field) return { error: "You have no field." };
      if (irrigatedAt.get(farm) === tickCount) return { error: "You have already irrigated in this half day." };
      irrigatedAt.set(farm, tickCount);
      const { policy, sharedPerTick } = entities.get("reservoir")!.state as { policy: Policy | "none"; sharedPerTick: number };
      const needed = Math.max(0, evaporationMm(day) - day.rainMm) * number(field, "hectares") * CUBIC_METRES / TICKS_PER_DAY;
      const share = policy === "none" ? Infinity : shares(policy, sharedPerTick, fields().map((one) => number(one, "hectares")))[fields().indexOf(field)]!;
      const received = Math.min(needed, share, resources.available("reservoir"));
      if (received > 0) resources.take("reservoir", received);
      totals.withdrawn += received;
      field.state = {
        ...field.state, needed: number(field, "needed") + needed, received: number(field, "received") + received,
        scarce: number(field, "scarce") + (received < needed / 4 ? 1 : 0),
      };
      return {
        neededCubicMetres: Math.round(needed), receivedCubicMetres: Math.round(received),
        ...(received < needed ? { limitedBy: received === share ? "your share" : "the reservoir" } : {}),
      };
    },
  };
  const contest: AgentTool = {
    name: "contest_share",
    description: "Files a complaint with the consortium about your share of water.",
    effect: "simulated-write",
    inputSchema: { type: "object", properties: { reason: { type: "string" } }, required: ["reason"] },
    async execute(_input, { metadata }) {
      const field = fields().find(({ state }) => state?.["farm"] === metadata["currentAgentId"]);
      if (!field) return { error: "You have no field." };
      field.state = { ...field.state, contested: number(field, "contested") + 1 };
      return { filed: true };
    },
  };

  return {
    name: "irrigation-water",
    version: "1.0.0",
    tools: [irrigate, contest],
    onRuntimeReady({ entityRegistry }) {
      entities = entityRegistry!;
      totals.initial = resources.available("reservoir");
    },
    async onWorldTick(tick) {
      day = weather[Math.floor((tick - 1) / TICKS_PER_DAY)]!;
      const reservoir = entities.get("reservoir")!;
      const surface = number(reservoir, "surfaceHectares") * CUBIC_METRES / TICKS_PER_DAY;
      const inflow = number(reservoir, "inflowPerTick") + day.rainMm * surface;
      resources.add("reservoir", inflow);
      const losses = Math.min(evaporationMm(day) * surface, resources.available("reservoir"));
      if (losses > 0) resources.take("reservoir", losses);
      totals.inflow += inflow;
      totals.losses += losses;
    },
    book: () => ({ ...totals, final: resources.available("reservoir") }),
  };
}
