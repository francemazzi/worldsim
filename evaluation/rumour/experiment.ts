/**
 * How a piece of news travels through a village of twelve, under four ways of routing speech.
 *
 * One person gets a piece of news with a detail that nobody could guess, a file number made up for
 * the run. The news is followed from sentence to sentence, with or without the number, so every
 * exposure can be traced back to that person.
 */
import type { LLMAdapter } from "../../src/llm/LLMAdapter.js";
import { createScenario } from "../../src/scenario/createScenario.js";
import { compileScenario } from "../../src/scenario/compileScenario.js";
import type { AgentMessage } from "../../src/types/AgentTypes.js";
import type { AttentionConfig } from "../../src/types/PerceptionTypes.js";
import type { ScenarioConfig } from "../../src/types/ScenarioTypes.js";
import type { LLMConfig, WorldConfig } from "../../src/types/WorldTypes.js";

export const CONDITIONS = ["broadcast", "proximity", "neutral-attention", "selective-attention"] as const;
export type Condition = (typeof CONDITIONS)[number];

export const ORIGIN = "massimo";
export const BRIDGE = "luca";
export const RUMOUR_TICK = 5;
const HEARING_KM = 0.05;
const METRES_PER_DEGREE = 111_195;

interface Person {
  id: string;
  group: "bar" | "square" | "church" | "school";
  /** Position along the main street. People hear each other within 50 metres. */
  metres: number;
  job: string;
  /** What they notice first. None of it says how to treat news. */
  interests: string[];
}

/** The school hears nobody but the caretaker, who stands halfway between it and the bar. */
export const PEOPLE: readonly Person[] = [
  { id: "massimo", group: "bar", metres: 0, job: "runs the bar", interests: ["coffee", "customers"] },
  { id: "carmela", group: "bar", metres: 10, job: "is a hairdresser", interests: ["hair", "customers"] },
  { id: "tonino", group: "bar", metres: 20, job: "is a retired railwayman", interests: ["trains", "cards"] },
  { id: "ornella", group: "square", metres: 45, job: "sells flowers", interests: ["flowers", "park"] },
  { id: "fausto", group: "square", metres: 55, job: "works at the town hall", interests: ["town", "file"] },
  { id: "gino", group: "square", metres: 65, job: "delivers the post", interests: ["letters", "streets"] },
  { id: "rosa", group: "church", metres: 95, job: "organises the parish fair", interests: ["fair", "town"] },
  { id: "piero", group: "church", metres: 105, job: "is the priest", interests: ["mass", "families"] },
  { id: "ida", group: "church", metres: 115, job: "is a retired nurse", interests: ["health", "garden"] },
  { id: "luca", group: "school", metres: -45, job: "is the school caretaker", interests: ["school", "park"] },
  { id: "andrea", group: "school", metres: -90, job: "teaches history", interests: ["history", "school"] },
  { id: "valentina", group: "school", metres: -93, job: "teaches the first year", interests: ["children", "park"] },
];

const titled = (id: string) => id[0]!.toUpperCase() + id.slice(1);

export function rumourText(detail: string): string {
  return `The town is selling the public park to a supermarket. The file number is ${detail}.`;
}

/** Four digits that depend on the replica only, so a run can be repeated. */
export function detailOf(replica: number): string {
  return String(1000 + ((replica * 7919 + 4273) % 9000));
}

/**
 * The same person sees the same prompt in every condition. Only routing and attention change.
 *
 * People act one at a time, in the order of the list. In the two conditions of legacy mode, speech
 * reaches only those who act later in the same tick (ADR 006), so the order is part of the result.
 */
export function buildScenario(condition: Condition, detail: string | undefined, ticks: number): ScenarioConfig {
  const perception = condition === "neutral-attention" || condition === "selective-attention";
  const attention = (person: Person): AttentionConfig => (condition === "selective-attention"
    ? { threshold: 0.2, budget: 2, distractibility: 0, interests: person.interests }
    : { threshold: 0, budget: PEOPLE.length });
  return {
    name: `rumour-${condition}`,
    maxTicks: ticks,
    tickIntervalMs: 0,
    ...(perception ? {
      interaction: {
        mode: "perception",
        defaultSenses: [{ channel: "sound", radiusKm: HEARING_KM }, { channel: "language" }],
      },
    } : {}),
    ...(detail === undefined ? {} : {
      interventions: [{
        id: "rumour",
        atTick: RUMOUR_TICK,
        privateMessage: { to: [ORIGIN], from: "a customer", text: rumourText(detail) },
      }],
    }),
    agents: PEOPLE.map((person) => ({
      id: person.id,
      role: "person" as const,
      name: titled(person.id),
      iterationsPerTick: 1,
      initiativeInterval: 1,
      systemPrompt: `You are ${titled(person.id)}. You live in a small town and spend your day near the ${person.group}. `
        + "Talk to the people around you about your day in one or two short sentences, in English.",
      profile: {
        name: titled(person.id),
        profession: person.job,
        personality: ["friendly"],
        goals: ["Have a good day"],
        location: {
          current: { latitude: 45 + person.metres / METRES_PER_DEGREE, longitude: 9, label: person.group },
        },
      },
      ...(perception ? { attention: attention(person) } : {}),
    })),
  };
}

/** Engine settings that differ between conditions. The rest is the same for all. */
export function routingOf(condition: Condition): Partial<WorldConfig> {
  if (condition === "broadcast") {
    return { defaultBroadcastRadius: 0, messageRouting: { unroutablePolicy: "broadcast" } };
  }
  if (condition === "proximity") {
    return { defaultBroadcastRadius: HEARING_KM, messageRouting: { unroutablePolicy: "drop" } };
  }
  return {};
}

export interface PersonTrace {
  id: string;
  group: Person["group"];
  /** The engine brought the news to this person, in any version. `from` is who said it. */
  delivery?: { tick: number; from: string };
  /** The news, in a version that somebody had said, was in what the model of this person was asked. */
  exposure?: { tick: number };
  /** The same, with the right number. */
  detailExposure?: { tick: number };
  /** They passed the news on, in any version. `sources` are the people they named. */
  repetition?: { tick: number; text: string; sources: string[] };
  /** The first act other than speech, after the exposure, about the park or the file. */
  decision?: { tick: number; text: string };
}

/** What somebody who had the news said about the matter. */
export interface Retelling {
  tick: number;
  agentId: string;
  text: string;
  /** The number: right, another one, or missing. `vague` is a mention of the park or the file that does not tell the news. */
  detail: "kept" | "changed" | "left out" | "vague";
}

export interface RunManifest {
  condition: Condition;
  replica: number;
  control: boolean;
  model: string;
  people: string[];
  ticks: number;
  rumourTick: number;
  maxAnswerTokens: number;
  engine: Partial<WorldConfig>;
}

export interface RunResult {
  manifest: RunManifest;
  detail: string;
  people: PersonTrace[];
  retellings: Retelling[];
  /** Exposures without a delivery from someone who knew. Must be empty. */
  unexplained: string[];
  /** Model calls before the rumour whose prompt already had a hint of it. Must be 0. */
  earlyHints: number;
  modelCalls: number;
  invalidAnswers: number;
  inputTokens: number;
  outputTokens: number;
}

export interface RunOptions {
  condition: Condition;
  replica: number;
  /** Without the rumour. */
  control?: boolean;
  ticks: number;
  llm: LLMConfig;
  /** The model that plays a person. */
  model: (agentId: string) => LLMAdapter;
}

const NEWS = /\b(?:park|parco)\b/i;
const SALE = /\b(?:supermarket|supermercato|sell|sells|selling|sold|sale|vend\w*)\b/i;
const HINT = /\b(?:selling the public park|file number)\b/i;
/** Prompts are in Italian until 2.0 (ADR 012), so models answer in either language. */
const ABOUT_THE_RUMOUR = /\b(?:park|parco|supermarket|supermercato|file|fascicolo|pratica)\b/i;

const textOf = (payload: unknown): string => {
  if (typeof payload === "string") return payload;
  const content = (payload as { content?: unknown } | null)?.content;
  return typeof content === "string" ? content : JSON.stringify(payload ?? "");
};

export async function runRumour(options: RunOptions): Promise<RunResult> {
  const { condition, replica, control = false, ticks, llm } = options;
  const detail = detailOf(replica);
  const knows = new RegExp(`\\b${detail}\\b`);
  const people = new Map<string, PersonTrace>(PEOPLE.map(({ id, group }) => [id, { id, group }]));
  const retellings: Retelling[] = [];
  const counts = { earlyHints: 0, modelCalls: 0, inputTokens: 0, outputTokens: 0 };
  const routing = routingOf(condition);

  /** Every sentence that carried the news, word for word. */
  const versions = new Set<string>();
  const carriesNews = (text: string) => knows.test(text) || (NEWS.test(text) && SALE.test(text));
  const delivered = (to: string, from: string, tick: number) => {
    const person = people.get(to);
    if (person && to !== from) person.delivery ??= { tick, from };
  };

  // The world gives each person a model name of their own, so that a prompt can be told from another.
  // Without plugins they have no tools: nobody walks away, and the groups stay as they are.
  const { maxTokens = 300 } = llm;
  const plan = compileScenario(buildScenario(condition, control ? undefined : detail, ticks));
  const world = createScenario(
    { ...plan, plugins: [], agents: plan.agents.map((agent) => ({ ...agent, llm: { model: agent.id } })) },
    { ...llm, maxTokens },
    {
      log: false,
      engine: { ...routing, maxConcurrentAgents: 1 },
      adapterFactory: ({ model: id }) => {
        const real = options.model(id);
        const ask = async (messages: AgentMessage[], call: () => ReturnType<LLMAdapter["chat"]>) => {
          const tick = world.engine.getContext().tickCount;
          const prompt = messages.map(({ content }) => content).join("\n");
          counts.modelCalls++;
          if ((control || tick < RUMOUR_TICK) && (knows.test(prompt) || HINT.test(prompt))) counts.earlyHints++;
          const person = people.get(id);
          if (person && knows.test(prompt)) person.detailExposure ??= { tick };
          if (person && (knows.test(prompt) || [...versions].some((text) => prompt.includes(text)))) {
            person.exposure ??= { tick };
          }
          const response = await call();
          counts.inputTokens += response.usage?.inputTokens ?? 0;
          counts.outputTokens += response.usage?.outputTokens ?? 0;
          return response;
        };
        return {
          chat: (messages, chatOptions) => ask(messages, () => real.chat(messages, chatOptions)),
          chatWithTools: (messages, tools, chatOptions) =>
            ask(messages, () => real.chatWithTools(messages, tools, chatOptions)),
        };
      },
    },
  );

  world.engine.use({
    name: "rumour-trace",
    version: "1.0.0",
    async onInterventionApplied({ privateMessage, tick }) {
      for (const id of privateMessage?.recipients ?? []) delivered(id, "a customer", tick);
    },
    async onPerceptDelivered(agentId, percepts, { tickCount }) {
      for (const { stimulus } of percepts) {
        const text = textOf(stimulus.payload);
        if (!people.get(stimulus.source.id)?.exposure || !carriesNews(text)) continue;
        versions.add(text);
        delivered(agentId, stimulus.source.id, tickCount);
      }
      return percepts;
    },
    async onMessageRouted({ messageId, from, recipients, tick }) {
      const message = world.engine.getMessageBus().getAllMessagesForTick(tick).find(({ id }) => id === messageId);
      if (!message || !people.get(from)?.exposure || !carriesNews(message.content)) return;
      versions.add(message.content);
      for (const id of recipients === "*" ? [...people.keys()] : recipients) delivered(id, from, tick);
    },
    async onAgentAction(action) {
      const person = people.get(action.agentId);
      if (!person?.exposure) return action;
      const text = textOf(action.payload);
      if (action.actionType === "speak") {
        if (carriesNews(text)) {
          person.repetition ??= {
            tick: action.tick,
            text,
            sources: PEOPLE.map(({ id }) => titled(id)).filter((name) => (
              name !== titled(person.id) && new RegExp(`\\b${name}\\b`).test(text)
            )),
          };
        }
        if (ABOUT_THE_RUMOUR.test(text)) {
          const numbers: string[] = text.match(/\b\d{4}\b/g) ?? [];
          retellings.push({
            tick: action.tick,
            agentId: person.id,
            text,
            detail: numbers.includes(detail) ? "kept" : !carriesNews(text) ? "vague" : numbers.length > 0 ? "changed" : "left out",
          });
        }
      } else if (ABOUT_THE_RUMOUR.test(text)) {
        person.decision ??= { tick: action.tick, text };
      }
      return action;
    },
  });
  await world.engine.start();

  return {
    manifest: {
      condition, replica, control, model: llm.model, people: PEOPLE.map(({ id }) => id), ticks,
      rumourTick: RUMOUR_TICK, maxAnswerTokens: maxTokens, engine: routing,
    },
    detail,
    people: [...people.values()],
    retellings,
    unexplained: unexplainedExposures([...people.values()]),
    invalidAnswers: world.engine.getEventLog().filter(({ type }) => type === "action:invalid").length,
    ...counts,
  };
}

/** Follows each exposure back to the customer who brought the news, through people who had it earlier. */
export function unexplainedExposures(people: PersonTrace[]): string[] {
  const byId = new Map(people.map((person) => [person.id, person]));
  const explained = ({ id, delivery, exposure }: PersonTrace, seen: ReadonlySet<string>): boolean => {
    if (!delivery || (exposure && delivery.tick > exposure.tick)) return false;
    if (id === ORIGIN) return delivery.from === "a customer";
    const teller = byId.get(delivery.from);
    if (!teller?.exposure || teller.exposure.tick > delivery.tick || seen.has(teller.id)) return false;
    return explained(teller, new Set([...seen, id]));
  };
  return people.filter((person) => person.exposure && !explained(person, new Set())).map(({ id }) => id);
}

export interface RunMetrics {
  /** The first one passed the news on. Without this it can reach nobody, whatever the routing. */
  told: boolean;
  /** People other than the first one who had the news, in any version, from 0 to 1. */
  reached: number;
  /** The same, with the right number. */
  reachedByDetail: number;
  /** Ticks after the rumour until half of the others knew, or `null` if that never happened. */
  ticksToHalf: number | null;
  /** Share of the sentences with the news whose number was changed or missing, or `null` without any. */
  distorted: number | null;
  tokensPerPersonReached: number | null;
}

export function metricsOf({ people, retellings, inputTokens, outputTokens }: RunResult): RunMetrics {
  const others = people.filter(({ id }) => id !== ORIGIN);
  const ticks = others.flatMap(({ exposure }) => (exposure ? [exposure.tick] : [])).sort((a, b) => a - b);
  const told = retellings.filter(({ detail }) => detail !== "vague");
  const half = ticks[Math.ceil(others.length / 2) - 1];
  return {
    told: people.some(({ id, repetition }) => id === ORIGIN && repetition),
    reached: ticks.length / others.length,
    reachedByDetail: others.filter(({ detailExposure }) => detailExposure).length / others.length,
    ticksToHalf: half === undefined ? null : half - RUMOUR_TICK,
    distorted: told.length === 0 ? null : told.filter(({ detail }) => detail !== "kept").length / told.length,
    tokensPerPersonReached: ticks.length === 0 ? null : Math.round((inputTokens + outputTokens) / ticks.length),
  };
}

export interface Spread {
  mean: number;
  min: number;
  max: number;
  /** Sample standard deviation, or `null` with fewer than two values. */
  deviation: number | null;
  values: number;
}

export function spreadOf(values: number[]): Spread | null {
  if (values.length === 0) return null;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  return {
    mean,
    min: Math.min(...values),
    max: Math.max(...values),
    deviation: values.length < 2 ? null : Math.sqrt(variance),
    values: values.length,
  };
}

/**
 * Replicas for a 95% interval of the mean no wider than `margin` on each side. At least 5.
 * `null` without any variation: a few equal runs say nothing about how much the next ones vary.
 */
export function replicasFor(deviation: number, margin: number): number | null {
  if (deviation === 0) return null;
  return Math.max(5, Math.ceil(((1.96 * deviation) / margin) ** 2));
}

/** What must be the same for two runs to be compared. */
export function comparable(manifests: RunManifest[]): boolean {
  const shared = manifests.map(({ model, people, ticks, rumourTick, maxAnswerTokens }) =>
    JSON.stringify({ model, people, ticks, rumourTick, maxAnswerTokens }));
  return new Set(shared).size <= 1;
}
