import { createHash } from "node:crypto";
import type { WorldEngine } from "../engine/WorldEngine.js";
import { EconomyPlugin } from "../plugins/built-in/EconomyPlugin.js";
import type { ScenarioAgentConfig, ScenarioConfig } from "../types/ScenarioTypes.js";
import type { BuiltInScenario } from "../types/WorldApiTypes.js";

export interface BuiltIn {
  scenario: ScenarioConfig;
  setup(engine: WorldEngine): void;
}

const MIN_PEOPLE = 5;
const MAX_PEOPLE = 1000;

export function buildScenario(name: BuiltInScenario, population: number, seed: string): BuiltIn {
  if (!Object.hasOwn(BUILT_IN, name)) throw new Error(`There is no scenario "${String(name)}". There is: ${Object.keys(BUILT_IN).join(", ")}.`);
  if (!Number.isInteger(population) || population < MIN_PEOPLE || population > MAX_PEOPLE) {
    throw new Error(`population must be a whole number from ${MIN_PEOPLE} to ${MAX_PEOPLE}, not ${population}.`);
  }
  return BUILT_IN[name](population, seed);
}

const BUILT_IN: Record<BuiltInScenario, (population: number, seed: string) => BuiltIn> = { "agricultural-community": agriculturalCommunity };

const NAMES = ["Ada", "Aldo", "Anna", "Bruno", "Carla", "Dario", "Elena", "Enzo", "Franca", "Gino", "Ines", "Ivo", "Lara", "Livio", "Luca", "Marta", "Mina", "Nico", "Olga", "Paolo", "Rita", "Sara", "Silvio", "Tea", "Ugo", "Vera"];
const SURNAMES = ["Baldi", "Conti", "Ferri", "Galli", "Leoni", "Longo", "Marini", "Monti", "Neri", "Orsi", "Pini", "Riva", "Rossi", "Sala", "Serra", "Testa", "Valli", "Villa", "Volpi", "Zanin"];
const TRAITS = ["careful", "curious", "generous", "impatient", "optimistic", "practical", "proud", "quiet", "sceptical", "stubborn", "talkative", "thrifty"];

interface Role {
  profession: string;
  goals: string[];
  prompt: string;
}
const ROLES: Record<string, Role> = {
  farmer: { profession: "Farmer", goals: ["Bring in a good wheat harvest", "Do not run out of money"], prompt: "You grow wheat. Each sowing uses one unit of fertilizer, which you buy from the supply store." },
  worker: { profession: "Farm worker", goals: ["Find work", "Put something aside"], prompt: "You work for the farmers of the community, who pay you by the day." },
  buyer: { profession: "Grain buyer", goals: ["Buy good wheat at the market price"], prompt: "You buy wheat from the farmers for the mill." },
  resident: { profession: "Resident", goals: ["Know what happens in the community"], prompt: "You live here and know most people. What happens to the farms matters to you." },
};
/** Of every ten people. The first five have one of each. */
const TEN_PEOPLE = ["farmer", "worker", "buyer", "resident", "farmer", "farmer", "worker", "farmer", "resident", "farmer"];
/** Groups of neighbours, 300 metres from each other: a voice does not go from one to the next. */
const PEOPLE_PER_PLACE = 8;
const PLACE_STEP = 0.0027;

/** Farmers, workers, buyers and residents, with a supply store and a wheat market. The numbers are made up. */
function agriculturalCommunity(population: number, seed: string): BuiltIn {
  const random = seededRandom(`agricultural-community/${seed}`);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const places = Math.ceil(population / PEOPLE_PER_PLACE);
  const columns = Math.ceil(Math.sqrt(places));
  const counts: Record<string, number> = {};
  const holders: Record<string, { money?: number; goods?: Record<string, number>; forSale?: Record<string, number> }> = {};

  const agents = Array.from({ length: population }, (_, i): ScenarioAgentConfig => {
    const role = TEN_PEOPLE[i % TEN_PEOPLE.length]!;
    const { profession, goals, prompt } = ROLES[role]!;
    counts[role] = (counts[role] ?? 0) + 1;
    const id = `${role}-${counts[role]}`;
    const name = `${pick(NAMES)} ${pick(SURNAMES)}`;
    const first = pick(TRAITS);
    const personality = [first, pick(TRAITS.filter((trait) => trait !== first))];
    holders[id] = { money: Math.round((role === "buyer" ? 800 : 60) * (0.5 + random())) };
    const place = i % places;
    return {
      id, name, role: "person", iterationsPerTick: 1,
      systemPrompt: `You are ${name}. ${prompt} Speak English. Say or do one thing at a time, in one or two short sentences.`,
      profile: {
        name, profession, personality, goals, age: 20 + Math.floor(random() * 55),
        location: { current: {
          latitude: 44 + Math.floor(place / columns) * PLACE_STEP + (random() - 0.5) * 0.0006,
          longitude: 11 + (place % columns) * PLACE_STEP * 1.39 + (random() - 0.5) * 0.0008,
          label: `hamlet ${place + 1}`,
        } },
      },
    };
  });
  const farmers = agents.map(({ id }) => id).filter((id) => id.startsWith("farmer-"));
  holders["supply-store"] = { goods: { fertilizer: farmers.length * 20 }, forSale: { fertilizer: farmers.length * 20 } };

  return {
    scenario: {
      name: "agricultural-community", description: "Farmers, workers, grain buyers and residents around a supply store and a wheat market.",
      agents,
      entities: [
        { id: "supply-store", kind: "place", name: "Supply store" },
        { id: "market", kind: "place", name: "Market", state: { prices: { fertilizer: 10, wheat: 2 } } },
      ],
    },
    setup: (engine) => {
      engine.use(new EconomyPlugin({
        market: "market", holders,
        recipes: [{ id: "grow_wheat", by: farmers, inputs: { fertilizer: 1 }, outputs: { wheat: 10 } }],
      }));
    },
  };
}

function seededRandom(seed: string): () => number {
  let count = 0;
  return () => createHash("sha256").update(`${seed}/${count++}`).digest().readUInt32BE() / 2 ** 32;
}
