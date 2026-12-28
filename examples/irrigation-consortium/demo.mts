import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { FiniteResourcesPlugin, JournalReader, compareRuns, compileScenarioFile, createScenario } from "worldsim";
import type { AgentMessage, LLMResponse, RunComparison, RunMetric, WorldIntervention } from "worldsim";
import { waterPlugin, type DayOfWeather, type Policy, type WaterBook } from "./water.mjs";

const here = dirname(fileURLToPath(import.meta.url));
/** What only the technician knows at first. */
export const NEWS = "empty in four days";
export const FORK_AT = 8;
/** What the consortium shares at each half day from the fork on, in cubic metres. */
export const SHARED = 900;
export const RUNS = ["no-policy", "equal", "area"] as const;
export type RunName = (typeof RUNS)[number];

/** The recorded week in Florence that the community demo uses too. */
export function recordedWeather(): DayOfWeather[] {
  const { daily } = JSON.parse(readFileSync(join(here, "../community-demo/data/weather.json"), "utf8")) as { daily: Record<string, number[]> };
  return daily["temperature_2m_max"]!.map((maxCelsius, day) => ({
    maxCelsius, minCelsius: daily["temperature_2m_min"]![day]!, rainMm: daily["precipitation_sum"]![day]!,
  }));
}

/**
 * Stand in for models. They know nothing but the prompt they get, so the technician can tell
 * the news only after the engine brought it, and a farm contests its share when its gate gives less.
 */
function scriptedPeople() {
  const spoke = new Set<string>();
  return ({ model: id }: { model: string }) => {
    const chat = async (messages: AgentMessage[]): Promise<LLMResponse> => {
      const last = messages.at(-1)!;
      const act = (actionType: string, content: string): LLMResponse => ({ content: JSON.stringify({ actionType, content }) });
      const call = (name: string, input: Record<string, unknown> = {}): LLMResponse => ({ content: "", toolCalls: [{ id: name, name, arguments: input }] });
      if (id === "technician" && !spoke.has(id) && messages.some(({ content }) => content.includes(NEWS))) {
        spoke.add(id);
        return act("speak", `Bad news: the reservoir will be ${NEWS}.`);
      }
      if (!id.startsWith("farm")) return act("observe", "I check the level of the reservoir.");
      if (last.role !== "tool") return call("irrigate");
      return last.content.includes("your share")
        ? call("contest_share", { reason: "My field needs more." })
        : act("observe", "I look at the crop.");
    };
    return { chat, chatWithTools: chat };
  };
}

/** From the fork on, everybody is told the rule, and the gates follow it. */
function decision(policy: Policy): WorldIntervention & { atTick: number } {
  const rule = policy === "equal" ? "in equal parts" : "in proportion to the hectares";
  return {
    id: `share-${policy}`, atTick: FORK_AT, cause: "consortium",
    publicEvent: { from: "consortium", text: `The reservoir will be ${NEWS}. From now on ${SHARED} cubic metres each half day are shared ${rule}.` },
    entityState: { reservoir: { policy, sharedPerTick: SHARED } },
  };
}

/** Runs the week once. A policy starts from the recorded run without one, and shares its past. */
export async function runWeek(directory: string, name: RunName): Promise<WaterBook> {
  const plan = compileScenarioFile(join(here, "scenario.json"));
  const { engine } = createScenario(
    {
      ...plan,
      // Each person gets a model of their own, so that the script knows who is asking.
      agents: plan.agents.map((agent) => ({ ...agent, llm: { model: agent.id } })),
      interventions: name === "no-policy" ? plan.interventions : [...plan.interventions, decision(name)],
    },
    { baseURL: "http://offline.invalid", apiKey: "none", model: "scripted" },
    {
      log: false,
      adapterFactory: scriptedPeople(),
      engine: {
        runId: name, journal: { directory }, seed: "dry week",
        ...(name === "no-policy" ? {} : { replay: { from: join(directory, "no-policy"), untilTick: FORK_AT - 1, then: "live" as const } }),
      },
    },
  );
  const resources = new FiniteResourcesPlugin();
  const water = waterPlugin(resources, recordedWeather());
  engine.use(resources);
  engine.use(water);
  await engine.start();
  return water.book();
}

const total = (key: string, id?: string): RunMetric => ({ entities }) => Object.entries(entities)
  .filter(([entity]) => (id ? entity === id : entity.startsWith("field-")))
  .reduce((sum, [, entity]) => sum + Number((entity["state"] as Record<string, unknown>)[key]), 0);

/** Every value that the demo shows, from the journals. */
export const metrics: Record<string, RunMetric> = {
  stock: total("quantity", "reservoir"),
  north: total("received", "field-north"),
  south: total("received", "field-south"),
  received: total("received"),
  unmet: (tick) => total("needed")(tick)! - total("received")(tick)!,
  scarce: total("scarce"),
  contested: total("contested"),
};

export function compareWeeks(directory: string): Promise<RunComparison> {
  return compareRuns(RUNS.map((name) => join(directory, name)), { metrics });
}

export interface Knowledge {
  /** The first tick in which the news was in something delivered to the agent. */
  delivered: Record<string, number>;
  /** The first tick in which the news was in its prompt. */
  known: Record<string, number>;
}

/** Who had the news and since when: from what was delivered, and from what models read. */
export async function newsIn(run: string): Promise<Knowledge> {
  const texts = new Map<string, boolean>();
  const knowledge: Knowledge = { delivered: {}, known: {} };
  for await (const { type, id, tick, subject = "", facts, content } of (await JournalReader.open(run)).entries()) {
    if (type === "message" || type === "stimulus") {
      const said = facts["sameContentAs"] ? texts.get(String(facts["sameContentAs"])) : JSON.stringify(content).includes(NEWS);
      texts.set(id, said ?? false);
      texts.set(String(facts["messageId"] ?? facts["stimulusId"]), said ?? false);
    } else if (type === "turn") {
      const read = [...facts["messages"] as string[], ...facts["percepts"] as string[]];
      if (read.some((one) => texts.get(one))) knowledge.delivered[subject] ??= tick;
    } else if (type === "model:call" && JSON.stringify(content).includes(NEWS)) {
      knowledge.known[subject] ??= tick;
    }
  }
  return knowledge;
}
