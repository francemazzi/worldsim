import type {
  ComparedRun, CompareRunsOptions, Divergence, MetricComparison, RunComparison, RunMetric, RunToCompare, Spread,
} from "../types/ComparisonTypes.js";
import type { JournalEntry, JournalManifest } from "../types/JournalTypes.js";
import type { RecordedTick } from "../types/ReplayTypes.js";
import { fingerprint } from "./fingerprint.js";
import { JournalReader } from "./JournalReader.js";
import { recordedTicks } from "./recordedTicks.js";

/** What is compared. Among differences that do not depend on each other, the first type here is reported. */
const ORDER: ReadonlyArray<JournalEntry["type"]> = [
  "tool:definition", "arrival", "intervention", "rules", "mcp:tools", "world:order", "turn", "model:call", "tool:call", "event", "message", "stimulus", "departure",
  "agent:state", "entity:state", "relationships",
];
const compared = new Set(ORDER);
/** What an agent does while the others do the same: who finished first says nothing. */
const THINKING = new Set<JournalEntry["type"]>(["turn", "model:call", "tool:call"]);
/** What a tool can do before its call is written, with its result. */
const EFFECTS = new Set<JournalEntry["type"]>(["event", "message", "stimulus"]);

const NOTHING = { actions: 0, messages: 0, toolCalls: 0, blockedActions: 0, tokens: 0 };

const energy: RunMetric = ({ agents }) => {
  const known = Object.values(agents).map((state) => state["energy"]).filter((value) => typeof value === "number");
  return known.length > 0 ? known.reduce((sum, value) => sum + value, 0) / known.length : undefined;
};

interface TickOfRun {
  state: RecordedTick;
  entries: JournalEntry[];
}

/**
 * Compares runs from their journals, tick by tick. The first is the reference. It describes what is
 * different, and does not say why: a model can answer differently to the same question.
 */
export async function compareRuns(runs: ReadonlyArray<string | RunToCompare>, options: CompareRunsOptions = {}): Promise<RunComparison> {
  if (runs.length < 2) throw new Error("compareRuns needs two runs or more.");
  const wanted = runs.map((run) => (typeof run === "string" ? { from: run } : run));
  const readers = await Promise.all(wanted.map(({ from }) => JournalReader.open(from)));
  const outcomes: unknown[] = [];
  const ticks = readers.map((reader, i) => ticksOf(reader, (outcome) => { outcomes[i] = outcome; }));
  const custom = Object.entries(options.metrics ?? {});
  const values: Record<string, Array<Array<number | undefined>>> = {};
  const totals = readers.map(() => ({ ...NOTHING }));
  const divergences: Array<Divergence | undefined> = readers.map(() => undefined);
  const lengths = readers.map(() => -1);

  let untilTick = -1;
  for (;;) {
    const steps = await Promise.all(ticks.map((run) => run.next()));
    steps.forEach((step, run) => { if (!step.done) lengths[run]!++; });
    if (steps.some(({ done }) => done)) break;
    untilTick++;
    const states = steps.map(({ value }) => value as TickOfRun);
    states.forEach(({ state, entries }, run) => {
      count(totals[run]!, entries);
      const known: Array<[string, number | undefined]> = [
        ...Object.entries(totals[run]!), ["averageEnergy", energy(state)], ...custom.map(([name, metric]) => [name, metric(state)] as [string, number | undefined]),
      ];
      for (const [name, value] of known) ((values[name] ??= readers.map(() => []))[run]!).push(value);
      if (run > 0) divergences[run] ??= findDivergence(untilTick, states[0]!.entries, entries);
    });
  }
  if (untilTick < 0) throw new Error("One of the runs did not reach its first tick: there is nothing to compare.");
  // What is left is only counted, and read to its end to know how each run ended.
  await Promise.all(ticks.map(async (run, i) => { while (!(await run.next()).done) lengths[i]!++; }));

  const metrics = Object.fromEntries(Object.entries(values).map(([name, byTick]) => [name, summarise(byTick)]));
  const described = readers.map(({ manifest }, i): ComparedRun => ({
    runId: manifest.runId, group: wanted[i]!.group, ticks: lengths[i]!, completed: outcomes[i] === "completed",
    models: modelsOf(manifest), divergence: divergences[i],
  }));
  return {
    runs: described, untilTick, metrics, groups: spreadByGroup(wanted, metrics),
    warnings: findWarnings(described, readers.map(({ manifest }) => manifest), untilTick),
  };
}

async function* ticksOf(reader: JournalReader, onEnd: (outcome: unknown) => void): AsyncGenerator<TickOfRun> {
  let entries: JournalEntry[] = [];
  const seen = async function* (): AsyncGenerator<JournalEntry> {
    for await (const entry of reader.entries()) {
      if (entry.type === "run:end") onEnd(entry.facts["outcome"]);
      if (compared.has(entry.type)) entries.push(entry);
      yield entry;
    }
  };
  for await (const state of recordedTicks(seen())) {
    yield { state, entries };
    entries = [];
  }
}

function count(totals: typeof NOTHING, entries: JournalEntry[]): void {
  for (const { type, facts } of entries) {
    if (type === "tool:call") totals.toolCalls++;
    if (type === "message") totals.messages++;
    if (type === "event" && facts["event"] === "action:executed") totals.actions++;
    if (type === "event" && facts["event"] === "action:blocked") totals.blockedActions++;
    if (type === "model:call" && !facts["cached"]) {
      const { inputTokens = 0, outputTokens = 0 } = (facts["usage"] ?? {}) as { inputTokens?: number; outputTokens?: number };
      totals.tokens += inputTokens + outputTokens;
    }
  }
}

function findDivergence(tick: number, first: JournalEntry[], here: JournalEntry[]): Divergence | undefined {
  const inFirst = byContent(first);
  const inHere = byContent(here);
  const onlyIn = (own: Map<string, JournalEntry[]>, other: Map<string, JournalEntry[]>): JournalEntry[] =>
    [...own].flatMap(([key, entries]) => entries.slice(other.get(key)?.length ?? 0));
  const missing = onlyIn(inFirst, inHere);
  const added = onlyIn(inHere, inFirst);
  const cause = [...originsOf(first, missing), ...originsOf(here, added)].sort(inOrder)[0]?.entry;
  if (!cause) return undefined;
  const same = ({ type, id }: JournalEntry): boolean => type === cause.type && id === cause.id;
  return {
    tick,
    cause: { type: cause.type, subject: cause.subject, first: factOf(missing.find(same)), here: factOf(added.find(same)) },
    differences: missing.length + added.length,
  };
}

/** The clock of the computer and the speed of the model are not a difference. */
function byContent(entries: JournalEntry[]): Map<string, JournalEntry[]> {
  const known = new Map<string, JournalEntry[]>();
  for (const entry of entries) {
    const { durationMs: _duration, ...facts } = entry.facts;
    // Notices about calls outside: a run that repeats another does not make them again.
    if (entry.type === "event" && String(facts["event"]).startsWith("tool:")) continue;
    const key = fingerprint([entry.type, entry.subject, facts, entry.content])
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, "")
      .replace(/"tickSequence":\d+,?/g, "");
    known.set(key, [...known.get(key) ?? [], entry]);
  }
  return known;
}

interface Origin {
  entry: JournalEntry;
  /** How many times agents had acted, one after the other, when it happened. */
  round: number;
}

/**
 * The different entries of a run that no other different entry comes before. There can be several,
 * because agents think at the same time. They read what others did only after a `world:order`. A
 * round with one agent is not in the journal: the others have finished, and only its own turn goes on.
 */
function originsOf(entries: JournalEntry[], different: JournalEntry[]): Origin[] {
  const isDifferent = new Set(different);
  const origins: Origin[] = [];
  const persons = new Set<string | undefined>();
  const changed = new Set<string | undefined>();
  let round = 0;
  for (const entry of callsBeforeEffects(entries)) {
    const { type, subject } = entry;
    if (type === "world:order") {
      if (origins.length > 0) break;
      round++;
    }
    // Control agents have no turn. They judge what the others do, so they come after it.
    if (type === "turn") persons.add(subject);
    if (!isDifferent.has(entry)) continue;
    const alone = THINKING.has(type) && persons.has(subject);
    if (origins.length === 0 || (alone && !changed.has(subject))) origins.push({ entry, round });
    if (!alone) break;
    changed.add(subject);
  }
  return origins;
}

/** A call to a tool is written when it ends, after what it did. */
function callsBeforeEffects(entries: JournalEntry[]): JournalEntry[] {
  const ordered: JournalEntry[] = [];
  for (const entry of entries) {
    let at = ordered.length;
    if (entry.type === "tool:call") {
      while (at > 0 && EFFECTS.has(ordered[at - 1]!.type) && ordered[at - 1]!.subject === entry.subject) at--;
    }
    ordered.splice(at, 0, entry);
  }
  return ordered;
}

function inOrder(a: Origin, b: Origin): number {
  return a.round - b.round || ORDER.indexOf(a.entry.type) - ORDER.indexOf(b.entry.type)
    || (a.entry.id < b.entry.id ? -1 : a.entry.id > b.entry.id ? 1 : 0);
}

function factOf(entry: JournalEntry | undefined): Pick<JournalEntry, "id" | "facts" | "content"> | undefined {
  return entry && { id: entry.id, facts: entry.facts, content: entry.content };
}

function summarise(byTick: Array<Array<number | undefined>>): MetricComparison {
  const last = byTick.map((ticks) => ticks.at(-1));
  const reference = last[0];
  return { byTick, last, difference: last.map((value) => (value === undefined || reference === undefined ? undefined : value - reference)) };
}

function spreadByGroup(runs: RunToCompare[], metrics: Record<string, MetricComparison>): RunComparison["groups"] {
  const names = [...new Set(runs.flatMap(({ group }) => group ?? []))];
  return Object.fromEntries(names.map((name) => [name, Object.fromEntries(Object.entries(metrics).flatMap(([metric, { last }]) => {
    const spread = spreadOf(last.filter((value, i): value is number => runs[i]!.group === name && value !== undefined));
    return spread ? [[metric, spread]] : [];
  }))]));
}

function spreadOf(values: number[]): Spread | undefined {
  if (values.length === 0) return undefined;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  const squares = values.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  return {
    runs: values.length, mean, standardDeviation: values.length > 1 ? Math.sqrt(squares / (values.length - 1)) : undefined,
    min: Math.min(...values), max: Math.max(...values),
  };
}

function modelsOf({ config, agents }: JournalManifest): string[] {
  const own = (config["llm"] as { model?: unknown } | undefined)?.model;
  return [...new Set([own, ...agents.map(({ model }) => model)].filter((model) => typeof model === "string"))].sort();
}

function findWarnings(runs: ComparedRun[], manifests: JournalManifest[], untilTick: number): string[] {
  const warnings: string[] = [];
  const list = (value: (run: ComparedRun, i: number) => unknown): string => runs.map((run, i) => `${run.runId}: ${String(value(run, i))}`).join(", ");
  const flag = (what: string, value: (run: ComparedRun, i: number) => unknown): void => {
    if (new Set(runs.map((run, i) => String(value(run, i)))).size > 1) warnings.push(`${what} (${list(value)}).`);
  };
  flag(`The runs do not have the same length. They are compared up to tick ${untilTick}`, ({ ticks }) => ticks);
  flag("The runs use different models", ({ models }) => models.join(" and "));
  flag("The runs are of different worlds", (_run, i) => manifests[i]!.worldId);
  flag("The runs were made by different versions of the engine", (_run, i) => manifests[i]!.engineVersion);
  flag("The runs do not have the same agents", (_run, i) => manifests[i]!.agents.map(({ id }) => id).sort().join(" "));
  const broken = runs.filter(({ completed }) => !completed).map(({ runId }) => runId);
  if (broken.length > 0) warnings.push(`Not all the runs reached their end: ${broken.join(", ")}.`);
  const groups = new Map<string, number>();
  for (const { runId, group } of runs) groups.set(group ?? runId, (groups.get(group ?? runId) ?? 0) + 1);
  const single = [...groups].filter(([, size]) => size === 1).map(([name]) => name);
  if (groups.size > 1 && single.length > 0) {
    warnings.push(
      `Only one run each for ${single.join(", ")}. This shows what happened in these runs, and not the effect of what is different between them: `
        + "a model can answer differently to the same question. Compare several replicas of each, with `group`.",
    );
  }
  return warnings;
}
