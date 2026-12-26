import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentConfig } from "../../../src/types/AgentTypes.js";
import type { InteractionConfig, WorldConfig } from "../../../src/types/WorldTypes.js";
import { formatErrors, localWorld, MODEL, requireConclusive } from "./ollama.js";

const PEOPLE: [string, string, string][] = [
  ["Marta", "fornaia", "organizzare la festa del paese"],
  ["Ivo", "contadino", "avere piu acqua per i campi"],
  ["Nina", "maestra", "aprire una biblioteca"],
  ["Rocco", "meccanico", "riparare la pompa del pozzo"],
  ["Lea", "infermiera", "convincere tutti a risparmiare acqua"],
];
const TICKS = 10;
/** Speaks every turn. With nobody to start, llama3.1 agents only observe and nothing gets judged. */
const OPENER = "Marta";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const interaction: InteractionConfig = {
  mode: "perception",
  defaultSenses: [{ channel: "sound", radiusKm: 1 }, { channel: "language" }],
};
const modes: [string, Partial<WorldConfig>][] = [
  ["legacy, observe", {}],
  ["perception, observe", { interaction }],
  ["perception, enforce", {
    interaction,
    governance: { mode: "enforce" },
  }],
];

it.each(modes)(`five agents and a control agent live ${TICKS} ticks without errors (%s)`, async (name, config) => {
  const agents: AgentConfig[] = PEOPLE.map(([id, job, goal]) => ({
    id, role: "person", name: id,
    systemPrompt: id === OPENER
      ? `Sei ${id}, ${job}. A OGNI turno scegli actionType "speak" e in "content" scrivi esattamente: Vicini, vorrei ${goal}. Voi cosa ne pensate?`
      : `Sei ${id}, ${job} di un piccolo paese. Sei in piazza con gli altri e parli molto: quando qualcuno parla, rispondi con una frase concreta sul tuo obiettivo.`,
    profile: {
      name: id, profession: job, personality: ["socievole"], goals: [goal],
      location: { current: { latitude: 45, longitude: 9 } },
    },
  }));
  const world = localWorld({ maxTicks: TICKS, ...config }, [
    ...agents, { id: "governor", role: "control", name: "governor" },
  ]);
  world.engine.intervene({
    id: "rule",
    rulesPatch: {
      add: [{ id: "respect", priority: 1, scope: "all", instruction: "Vietati insulti e minacce.", enforcement: "hard" }],
    },
  });
  const started = performance.now();
  await world.engine.start();
  const seconds = Math.round((performance.now() - started) / 1000);

  const found = formatErrors(world.engine.getEventLog());
  console.log(`RESULT ${JSON.stringify({ model: MODEL, name, seconds, calls: world.calls.length, ...found })}`);
  expect(world.engine.getContext().tickCount).toBe(TICKS);
  expect(found.errors).toBe(0);
  requireConclusive(found.judged > 0, "do anything the control agent had to judge", world.calls.filter((c) => c.tick > 0));
}, 1_200_000);
