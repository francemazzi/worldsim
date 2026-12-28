import type { Relationship } from "../types/GraphTypes.js";
import type { JournalEntry } from "../types/JournalTypes.js";
import type { RecordedEvent, RecordedTick } from "../types/ReplayTypes.js";
import type { RuleSet } from "../types/RulesTypes.js";

type States = Record<string, Record<string, unknown>>;
type Link = Pick<Relationship, "from" | "to" | "type">;

const STATEFUL = new Set<JournalEntry["type"]>(["agent:state", "entity:state", "relationships", "rules", "event"]);

/** Adds up the changes of a journal, one tick at a time. A tick that was interrupted is left out. */
export async function* recordedTicks(entries: AsyncIterable<JournalEntry>): AsyncIterable<RecordedTick> {
  let agents: States = {};
  let entities: States = {};
  let relationships = new Map<string, Relationship>();
  let ruleSets: RuleSet[] = [];
  let events: RecordedEvent[] = [];
  const omitted = new Set<string>();
  const keyOf = ({ from, to, type }: Link): string => JSON.stringify([from, to, type]);
  const at = (tick: number): RecordedTick => ({
    tick, agents, entities, relationships: [...relationships.values()], ruleSets, events, omitted: [...omitted].sort(),
  });

  for await (const { type, tick, subject, facts, content, omitted: left } of entries) {
    if (type === "tick:start" && tick === 1) yield at(0);
    if (type === "tick:start") events = [];
    if (type === "tick:end") yield at(tick);
    if (!STATEFUL.has(type)) continue;
    if (left) omitted.add(type);
    // Every tick keeps its own objects: the ones already given do not change.
    if (type === "agent:state") agents = withChange(agents, subject!, facts, content);
    else if (type === "entity:state") entities = withChange(entities, subject!, facts, content);
    else if (type === "rules") ruleSets = (content?.["ruleSets"] ?? facts["ruleSets"]) as RuleSet[];
    else if (type === "relationships") {
      relationships = new Map(relationships);
      for (const link of facts["ended"] as Link[]) relationships.delete(keyOf(link));
      for (const link of (content?.["relationships"] ?? facts["changed"]) as Relationship[]) relationships.set(keyOf(link), link);
    } else {
      events.push({ ...facts as unknown as RecordedEvent, agentId: subject, ...(content ?? {}) });
    }
  }
}

function withChange(states: States, id: string, facts: Record<string, unknown>, changes: Record<string, unknown> = {}): States {
  const { [id]: known = {}, ...others } = states;
  if (facts["removed"]) return others;
  const state = Object.fromEntries(Object.entries({ ...known, ...changes }).filter(([, value]) => value !== null));
  return { ...others, [id]: state };
}
