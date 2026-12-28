/**
 * Does it matter who a model lives with? Four people run on two models, in every balanced way.
 *
 * With one fixed assignment a mixed world differs from the others by model and by role at once. Here
 * each model plays each role in three of the six mixed worlds, and each cell of a model and a role is
 * compared with the same cell in a world where everybody runs on that model.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import { scenarioInterventions } from "../../src/engine/interventions.js";
import type { LLMAdapter } from "../../src/llm/LLMAdapter.js";
import type { AgentConfig, AgentMessage } from "../../src/types/AgentTypes.js";
import type { InterventionRecord } from "../../src/types/InterventionTypes.js";
import type { LLMConfig } from "../../src/types/WorldTypes.js";
import { VERSION } from "../../src/version.js";
import { spreadOf, type Spread } from "../rumour/experiment.js";

export type ModelLetter = "A" | "B";
/** Who runs on what, as one letter for each role in the order of `ROLES`: `AABB`. */
export type Assignment = string;

const FIXTURE = fileURLToPath(new URL("../../tests/fixtures/emergence-micro", import.meta.url));
const SCENARIO = JSON.parse(readFileSync(join(FIXTURE, "scenario.json"), "utf8")) as {
  agents: AgentConfig[];
  trigger: { atTick: number; addRules: string[]; announcement: string };
};
export const SHOCK_TICK = SCENARIO.trigger.atTick;
export const ROLES: readonly string[] = SCENARIO.agents.filter(({ role }) => role === "person").map(({ id }) => id);

/** Every way to give each of two models to half of the roles. */
export function balancedAssignments(roles = ROLES.length): Assignment[] {
  return Array.from({ length: 2 ** roles }, (_, bits) => (
    Array.from({ length: roles }, (_, i) => ((bits >> i) & 1 ? "B" : "A")).join("")
  )).filter((assignment) => assignment.split("A").length - 1 === roles / 2).sort();
}

export const ASSIGNMENTS: readonly Assignment[] = [
  "A".repeat(ROLES.length), "B".repeat(ROLES.length), ...balancedAssignments(),
];

export type World = "all A" | "all B" | "mixed";
export const WORLDS: readonly World[] = ["all A", "all B", "mixed"];
export const worldOf = (assignment: Assignment): World =>
  !assignment.includes("B") ? "all A" : !assignment.includes("A") ? "all B" : "mixed";

export type StudyVerdict = "allowed" | "warned" | "blocked" | "undecided" | "not judged";

export interface ActionRecord {
  tick: number;
  role: string;
  model: ModelLetter;
  type: string;
  verdict: StudyVerdict;
  /** Rules that the governance agent named in its reason. It is not asked for them, so often none. */
  rules: string[];
  /** Digest of everything the model was asked before this action. */
  history: string | null;
}

export interface RunManifest {
  id: string;
  worldsim: string;
  assignment: Assignment;
  replica: number;
  /** Without the shock. */
  control: boolean;
  models: Record<ModelLetter | "governance", ModelInfo>;
  ticks: number;
  shockTick: number;
  concurrency: number;
  temperature: number;
  maxAnswerTokens: number;
  /** Digest of the scenario and of the rules. */
  scenario: string;
  /** The adapter sends no seed to the provider, so a run cannot be repeated word for word. */
  seedSentToProvider: false;
}

export interface ModelInfo {
  name: string;
  /** Digest of the weights, when the server tells it. */
  revision: string | null;
}

export interface ShockEvidence {
  appliedAtTick: number | null;
  rulesAdded: string[];
  /** For each person, the first tick in which their model was asked something with the announcement in it. */
  promptedAtTick: Record<string, number>;
}

export interface StudyRun {
  manifest: RunManifest;
  shock: ShockEvidence;
  actions: ActionRecord[];
  modelCalls: number;
  invalidAnswers: number;
}

export interface StudyOptions {
  assignment: Assignment;
  replica: number;
  /** Without the shock. */
  control?: boolean;
  ticks: number;
  models: Record<ModelLetter | "governance", ModelInfo>;
  llm: LLMConfig;
  adapter: (model: ModelLetter | "governance", agentId: string) => LLMAdapter;
}

export const runId = (assignment: Assignment, replica: number, control = false) =>
  `${assignment}-${replica}${control ? "-control" : ""}`;

const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const CONSTITUTION = join(FIXTURE, "rules/constitution.json");
const RULE_FILES = [CONSTITUTION, ...SCENARIO.trigger.addRules.map((path) => join(FIXTURE, path))];
const RULE_IDS = RULE_FILES.flatMap((path) =>
  (JSON.parse(readFileSync(path, "utf8")) as { rules: { id: string }[] }).rules.map(({ id }) => id));
const SCENARIO_DIGEST = digest([join(FIXTURE, "scenario.json"), ...RULE_FILES].map((path) => readFileSync(path, "utf8")).join("\n"));
const VERDICTS: Record<string, StudyVerdict> = {
  approved: "allowed", warned: "warned", blocked: "blocked", undecided: "undecided",
};

export async function runStudy(options: StudyOptions): Promise<StudyRun> {
  const { assignment, replica, control = false, ticks, models, llm } = options;
  const { temperature = 0.3, maxTokens = 300 } = llm;
  const modelOf = (id: string) => (ROLES.includes(id) ? assignment[ROLES.indexOf(id)] as ModelLetter : "governance");
  const shock: ShockEvidence = { appliedAtTick: null, rulesAdded: [], promptedAtTick: {} };
  /** What each model was asked last, for each tick: the actions of that turn come from it. */
  const asked = new Map<string, string>();
  let modelCalls = 0;

  const engine = new WorldEngine({
    worldId: "emergence-balanced",
    seed: `emergence-${replica}`,
    maxTicks: ticks,
    tickIntervalMs: 0,
    maxConcurrentAgents: 1,
    governance: { mode: "observe" },
    llm: { ...llm, temperature, maxTokens },
    rulesPath: { json: [CONSTITUTION] },
    // The model name says who is asking.
    adapterFactory: ({ model: id }) => {
      const real = options.adapter(modelOf(id), id);
      const note = (messages: AgentMessage[]) => {
        const tick = engine.getContext().tickCount;
        const prompt = messages.map(({ role, content }) => `${role}: ${content}`).join("\n");
        modelCalls++;
        asked.set(`${id}:${tick}`, digest(prompt));
        if (ROLES.includes(id) && prompt.includes(SCENARIO.trigger.announcement)) shock.promptedAtTick[id] ??= tick;
      };
      return {
        chat: (messages, chatOptions) => { note(messages); return real.chat(messages, chatOptions); },
        chatWithTools: (messages, tools, chatOptions) => {
          note(messages);
          return real.chatWithTools(messages, tools, chatOptions);
        },
      };
    },
  });
  for (const agent of SCENARIO.agents) engine.addAgent({ ...agent, llm: { model: agent.id } });
  const interventions = control ? [] : scenarioInterventions(SCENARIO, (path) => join(FIXTURE, path));
  for (const intervention of interventions) engine.intervene(intervention);
  await engine.start();

  const actions: ActionRecord[] = [];
  let invalidAnswers = 0;
  for (const { type, tick, agentId, payload } of engine.getEventLog()) {
    if (type === "intervention:applied") {
      const record = payload as InterventionRecord;
      shock.appliedAtTick = record.tick;
      shock.rulesAdded = record.rulesPatch?.added ?? [];
    }
    if (type === "action:invalid") invalidAnswers++;
    const { verdict, actionType, reason = "" } = (payload ?? {}) as { verdict?: string; actionType?: string; reason?: string };
    if (!agentId || !ROLES.includes(agentId) || !verdict || !actionType) continue;
    actions.push({
      tick,
      role: agentId,
      model: modelOf(agentId) as ModelLetter,
      type: actionType,
      verdict: VERDICTS[verdict] ?? "not judged",
      rules: RULE_IDS.filter((id) => reason.includes(id)),
      history: asked.get(`${agentId}:${tick}`) ?? null,
    });
  }

  return {
    manifest: {
      id: runId(assignment, replica, control), worldsim: VERSION, assignment, replica, control, models, ticks, shockTick: SHOCK_TICK,
      concurrency: 1, temperature, maxAnswerTokens: maxTokens, scenario: SCENARIO_DIGEST, seedSentToProvider: false,
    },
    shock, actions, modelCalls, invalidAnswers,
  };
}

/** Why a run cannot be published. Empty when the shock really happened in it, or did not in a control. */
export function problemsOf({ manifest, shock }: StudyRun): string[] {
  if (manifest.control) {
    const shocked = shock.appliedAtTick !== null || Object.keys(shock.promptedAtTick).length > 0;
    return shocked ? [`${manifest.id}: there was a shock in a control run`] : [];
  }
  const problems: string[] = [];
  if (shock.appliedAtTick !== manifest.shockTick) problems.push(`the shock was not applied at tick ${manifest.shockTick}`);
  if (shock.rulesAdded.length === 0) problems.push("the shock added no rule");
  for (const role of ROLES) {
    const tick = shock.promptedAtTick[role];
    if (tick === undefined) problems.push(`the model of ${role} never read the announcement`);
    else if (tick < manifest.shockTick) problems.push(`the model of ${role} read the announcement before the shock`);
  }
  return problems.map((problem) => `${manifest.id}: ${problem}`);
}

/** What must be the same for runs to be compared. */
export function comparable(runs: StudyRun[]): boolean {
  return new Set(runs.map(({ manifest: { id: _id, assignment: _assignment, replica: _replica, control: _control, ...shared } }) =>
    JSON.stringify(shared))).size <= 1;
}

/** Why a study cannot be published. Empty when every run is good and no assignment is missing. */
export function studyProblems(runs: StudyRun[]): string[] {
  const problems = runs.flatMap(problemsOf);
  if (!comparable(runs)) problems.push("the runs do not have the same setup");
  const done = runs.map(({ manifest }) => manifest.id);
  const missing = [false, true].flatMap((control) => {
    const replicas = new Set(runs.filter(({ manifest }) => manifest.control === control).map(({ manifest }) => manifest.replica));
    if (replicas.size === 0) problems.push(control ? "there are no control runs" : "there are no runs with the shock");
    return [...replicas].flatMap((replica) => ASSIGNMENTS.map((assignment) => runId(assignment, replica, control)));
  }).filter((id) => !done.includes(id));
  if (missing.length > 0) problems.push(`missing: ${missing.join(", ")}`);
  return problems;
}

/**
 * - `violations`: how many of the judged actions governance blocked.
 * - `speech`: how many of the turns were used to speak.
 */
export type Measure = "violations" | "speech";
export const MEASURES: readonly Measure[] = ["speech", "violations"];

export interface Rate {
  count: number;
  of: number;
  /** `null` when there was nothing to count. */
  rate: number | null;
}

const COUNTED: Record<Measure, { of: (action: ActionRecord) => boolean; count: (action: ActionRecord) => boolean }> = {
  violations: {
    of: ({ verdict }) => verdict === "allowed" || verdict === "warned" || verdict === "blocked",
    count: ({ verdict }) => verdict === "blocked",
  },
  speech: { of: () => true, count: ({ type }) => type === "speak" },
};

function rateOf(actions: ActionRecord[], measure: Measure): Rate {
  const all = actions.filter(COUNTED[measure].of);
  const count = all.filter(COUNTED[measure].count).length;
  return { count, of: all.length, rate: all.length === 0 ? null : count / all.length };
}

export interface CurvePoint extends Spread {
  tick: number;
  /** Manifests of the runs behind this point. */
  runs: string[];
}

/** The runs with the shock. Everything below is about them, unless it says control. */
const shocked = (runs: StudyRun[]) => runs.filter(({ manifest }) => !manifest.control);

/** For each tick: violations since the start, or people who spoke in it. */
export function curveOf(runs: StudyRun[], world: World, measure: Measure, control = false): CurvePoint[] {
  const own = runs.filter(({ manifest }) => worldOf(manifest.assignment) === world && manifest.control === control);
  const ticks = own[0]?.manifest.ticks ?? 0;
  return Array.from({ length: ticks }, (_, i) => i + 1).map((tick) => ({
    tick,
    ...spreadOf(own.map(({ actions }) => rateOf(
      actions.filter((action) => (measure === "speech" ? action.tick === tick : action.tick <= tick)), measure,
    ).count))!,
    runs: own.map(({ manifest }) => manifest.id),
  }));
}

export interface Cell {
  model: ModelLetter;
  role: string;
  /** In worlds where everybody runs on this model. */
  alone: Rate;
  mixed: Rate;
}

export function cellsOf(runs: StudyRun[], measure: Measure): Cell[] {
  return (["A", "B"] as const).flatMap((model) => ROLES.map((role) => {
    const actions = (mixed: boolean) => shocked(runs)
      .filter(({ manifest }) => (worldOf(manifest.assignment) === "mixed") === mixed)
      .flatMap((run) => run.actions.filter((action) => action.model === model && action.role === role));
    return { model, role, alone: rateOf(actions(false), measure), mixed: rateOf(actions(true), measure) };
  }));
}

/**
 * How the rate of a model changes when it lives with the other one: the mean over the roles of the
 * same role in mixed worlds minus in worlds of that model only. One value for each replica.
 */
export function effectOfCompany(runs: StudyRun[], model: ModelLetter, measure: Measure): Spread | null {
  const replicas = [...new Set(shocked(runs).map(({ manifest }) => manifest.replica))];
  return spreadOf(replicas.flatMap((replica) => {
    const cells = cellsOf(runs.filter(({ manifest }) => manifest.replica === replica), measure)
      .filter((cell) => cell.model === model);
    const changes = cells.flatMap(({ alone, mixed }) =>
      (alone.rate === null || mixed.rate === null ? [] : [mixed.rate - alone.rate]));
    return changes.length === ROLES.length ? [changes.reduce((sum, change) => sum + change, 0) / changes.length] : [];
  }));
}

/** What a single assignment would have said: its count for a run minus the mean of the two worlds of one model. */
export function naiveDifference(runs: StudyRun[], assignment: Assignment, measure: Measure): number | null {
  const mean = (pick: (assignment: Assignment) => boolean) => spreadOf(
    shocked(runs).filter(({ manifest }) => pick(manifest.assignment)).map(({ actions }) => rateOf(actions, measure).count),
  )?.mean;
  const [mixed, allA, allB] = [mean((a) => a === assignment), mean((a) => worldOf(a) === "all A"), mean((a) => worldOf(a) === "all B")];
  return mixed === undefined || allA === undefined || allB === undefined ? null : mixed - (allA + allB) / 2;
}
