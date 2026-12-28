import type { ActionExplanation, MissedItem, ReadItem, SentMessage } from "../types/ExplanationTypes.js";
import type { JournalEntry } from "../types/JournalTypes.js";
import type { Rule } from "../types/RulesTypes.js";
import type { TurnRecord } from "../agents/internal/AgentDeps.js";
import { JournalReader } from "./JournalReader.js";

/** The rule sets of a `rules` entry, with their rules or only the IDs of these. */
type RecordedRules = Array<{ rules: Array<Rule | string> }>;

/** What others can hear or see (ADR 011). */
const OPEN = new Set(["speak", "interact"]);

interface Found {
  /** The entries of the tick, in order. */
  tick: JournalEntry[];
  before: JournalEntry[];
  rules: JournalEntry | undefined;
  outcome: JournalEntry;
}

/**
 * Tells what an agent had in front of it when it acted, and what followed, from the journal of the
 * run: `from` is the folder of the run. Nothing is computed again, so it is what happened also when
 * agents have moved since. It has no part in what the model was thinking.
 */
export async function explainAction(from: string, actionId: string): Promise<ActionExplanation | undefined> {
  const found = await findAction(from, actionId);
  if (!found) return undefined;
  const { tick: entries, rules, outcome } = found;
  const { facts, content, subject: agentId = "", tick } = outcome;
  const payload = (content?.["payload"] ?? {}) as Record<string, unknown>;

  // Its turn: from what it read, to what it read next.
  const number = Number(actionId.slice(actionId.lastIndexOf(":") + 1));
  const turns = entries.filter(({ type, subject }) => type === "turn" && subject === agentId);
  const turn = turns.filter((entry) => turnOf(entry).firstAction <= number).at(-1);
  const until = turns[turns.indexOf(turn!) + 1]?.seq ?? Infinity;
  const ofTurn = turn ? entries.filter(({ seq, subject }) => subject === agentId && seq > turn.seq && seq < until) : [];

  const tookEffect = facts["event"] !== "action:blocked";
  const usedTools = tookEffect && facts["actionType"] === "tool_call";
  // A tool that sends a message, such as a phone, does it in the turn of the agent.
  const messages = tookEffect ? sent([
    ...entries.filter((entry) => entry.facts["actionId"] === actionId),
    ...(usedTools ? ofTurn.filter((entry) => !entry.facts["actionId"]) : []),
  ]) : [];
  const metadata = entries.find((entry) => entry.type === "stimulus" && entry.facts["actionId"] === actionId)?.content?.["metadata"]
    ?? entries.find((entry) => entry.type === "message" && entry.facts["actionId"] === actionId)?.content?.["metadata"];
  const { inResponseTo, inResponseToInferred } = (metadata ?? {}) as { inResponseTo?: string; inResponseToInferred?: boolean };

  return {
    actionId, agentId, tick,
    actionType: String(facts["actionType"]),
    payload: payload["payload"],
    private: !OPEN.has(String(facts["actionType"])) || facts["private"] === true || messages.some((message) => message.private),
    outcome: {
      tookEffect, verdict: facts["verdict"] as string | undefined,
      reason: payload["reason"] as string | undefined, suggestion: payload["suggestion"] as string | undefined,
    },
    respondsTo: inResponseTo ? { stimulusId: inResponseTo, stated: !inResponseToInferred } : undefined,
    ...(turn ? await inFrontOf(from, agentId, turn, found) : { read: [], missed: [] }),
    rules: rulesFor(rules),
    effects: { messages, tools: usedTools ? toolsIn(ofTurn) : [] },
    changedInTick: entries.filter(({ type, subject }) => (type === "agent:state" && subject === agentId) || type === "entity:state").map((entry) => ({
      kind: entry.type === "agent:state" ? "agent" as const : "entity" as const,
      id: entry.subject ?? "", changes: (entry.facts["changed"] ?? ["removed"]) as string[], values: entry.content,
    })),
    cost: costOf(ofTurn),
  };
}

/** Reads up to the end of the tick of the action. */
async function findAction(from: string, actionId: string): Promise<Found | undefined> {
  let tick: JournalEntry[] = [];
  let before: JournalEntry[] = [];
  let rules: JournalEntry | undefined;
  let outcome: JournalEntry | undefined;
  for await (const entry of (await JournalReader.open(from)).entries()) {
    if (entry.type === "tick:start") {
      if (outcome) break;
      [before, tick] = [tick, []];
    }
    if (entry.type === "rules" && !outcome) rules = entry;
    if (entry.type === "event" && entry.facts["actionId"] === actionId && String(entry.facts["event"]).startsWith("action:")) outcome = entry;
    // Prompts and vectors are long, and nothing here needs their text.
    if (entry.type !== "embedding") tick.push(entry.type === "model:call" ? { ...entry, content: undefined } : entry);
  }
  return outcome && { tick, before, rules, outcome };
}

function turnOf(entry: JournalEntry): TurnRecord {
  return entry.facts as unknown as TurnRecord;
}

async function inFrontOf(from: string, agentId: string, turn: JournalEntry, { tick, before }: Found): Promise<Pick<ActionExplanation, "read" | "missed">> {
  const { messages, percepts, ignored } = turnOf(turn);
  const wanted = new Set([...messages, ...percepts]);
  const items = new Map<string, ReadItem>();
  const texts = new Map<string, unknown>();
  // A message can have waited for many ticks.
  for await (const entry of (await JournalReader.open(from)).entries()) {
    if (entry.seq > turn.seq) break;
    if (entry.type === "message") {
      const id = String(entry.facts["messageId"]);
      if (!wanted.has(id)) continue;
      texts.set(entry.id, entry.content?.["content"]);
      items.set(id, { ...describe(entry, id, "message"), content: texts.get(String(entry.facts["sameContentAs"] ?? entry.id)) });
    } else if (entry.type === "stimulus" && wanted.has(String(entry.facts["stimulusId"]))) {
      const id = String(entry.facts["stimulusId"]);
      items.set(id, { ...describe(entry, id, "stimulus"), content: entry.content?.["payload"] });
    }
  }

  const reasonFor = (id: string, missedBy: Record<string, string[]>, receivedBy: string[]): string | undefined => {
    if (ignored.attention.includes(id)) return "attention";
    if (ignored.plugin.includes(id)) return "plugin";
    const reason = Object.entries(missedBy).find(([, agents]) => agents.includes(agentId))?.[0];
    // Received and not here: it was read before.
    return reason ?? (receivedBy.includes(agentId) ? undefined : "too_far_or_no_sense");
  };
  // What agents do is noticed in the next tick. The rest, such as an intervention, in the same one.
  const actingSince = (entries: JournalEntry[]): number => entries.find(({ type }) => type === "turn")?.seq ?? Infinity;
  const noticeable = [
    ...before.filter(({ seq }) => seq > actingSince(before)),
    ...tick.filter(({ seq }) => seq < actingSince(tick)),
  ].filter(({ type, subject, facts }) => type === "stimulus" && subject !== agentId && !wanted.has(String(facts["stimulusId"])));
  const missed = noticeable.flatMap((entry): MissedItem[] => {
    const id = String(entry.facts["stimulusId"]);
    const reason = reasonFor(id, entry.facts["missedBy"] as Record<string, string[]>, entry.facts["receivedBy"] as string[]);
    if (!reason) return [];
    const { private: _private, ...item } = describe(entry, id, "stimulus");
    return [{ ...item, reason }];
  });
  return { read: [...percepts, ...messages].flatMap((id) => items.get(id) ?? []), missed };
}

function describe({ facts, subject, tick }: JournalEntry, id: string, kind: ReadItem["kind"]): Omit<ReadItem, "content"> {
  return {
    id, kind, tick, from: subject ?? "world", type: String(facts["type"] ?? facts["kind"]), private: facts["private"] === true,
    actionId: facts["actionId"] as string | undefined,
  };
}

function sent(entries: JournalEntry[]): SentMessage[] {
  const messages = new Map<string, SentMessage>();
  for (const { type, facts, content } of entries) {
    if (type !== "message") continue;
    const messageId = String(facts["messageId"]);
    const known = messages.get(messageId);
    if (known) known.to.push(String(facts["to"]));
    else {
      messages.set(messageId, {
        messageId, to: [String(facts["to"])], type: String(facts["type"]), private: facts["private"] === true, content: content?.["content"],
      });
    }
  }
  return [...messages.values()];
}

function toolsIn(entries: JournalEntry[]): ActionExplanation["effects"]["tools"] {
  return entries.filter(({ type }) => type === "tool:call").map(({ facts, content }) => ({
    tool: String(facts["tool"]), effect: facts["effect"] as string | undefined, failed: facts["failed"] === true,
    input: content?.["input"], result: content?.["result"], error: content?.["error"] as string | undefined,
  }));
}

function rulesFor(entry: JournalEntry | undefined): ActionExplanation["rules"] {
  const sets = (entry?.content?.["ruleSets"] ?? entry?.facts["ruleSets"] ?? []) as RecordedRules;
  return sets.flatMap(({ rules }) => rules)
    .map((rule) => (typeof rule === "string" ? { id: rule } : rule))
    .filter((rule: Partial<Rule>) => rule.scope !== "control");
}

function costOf(entries: JournalEntry[]): ActionExplanation["cost"] {
  const cost: ActionExplanation["cost"] = { models: [], requests: 0, cached: 0, inputTokens: 0, outputTokens: 0, durationMs: 0 };
  for (const { type, facts } of entries) {
    if (type !== "model:call") continue;
    const model = String(facts["model"]);
    if (!cost.models.includes(model)) cost.models.push(model);
    if (facts["cached"]) {
      cost.cached++;
      continue;
    }
    const { inputTokens = 0, outputTokens = 0 } = (facts["usage"] ?? {}) as { inputTokens?: number; outputTokens?: number };
    cost.requests++;
    cost.inputTokens += inputTokens;
    cost.outputTokens += outputTokens;
    cost.durationMs += Number(facts["durationMs"] ?? 0);
  }
  return cost;
}
