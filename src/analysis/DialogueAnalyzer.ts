import type { AgentAction } from "../types/AgentTypes.js";
import type { Conversation } from "../types/ConversationTypes.js";
import { compareTimelineMetadata, getTimelineOffset } from "../engine/IntraTickTimeline.js";
import type { TimelineMetadata } from "../types/TimelineTypes.js";
import type {
  ConversationStats,
  DialogueAnalysis,
  MessageLengthStat,
  ResponseRate,
  SpeakEdge,
  VoiceShare,
} from "../types/ReportTypes.js";

export interface DialogueAnalyzerInput {
  /** What was said during the run, in any order. See `speechOf`. */
  speeches: readonly Speech[];
  /** Conversations tracked by the ConversationManager (active + ended). */
  conversations?: Conversation[] | undefined;
  /** Agent ids in the world (used to stabilize output ordering). */
  agentIds: string[];
  /** Max tick distance for reply attribution (default 3). */
  replyWindow?: number;
}

const DEFAULT_REPLY_WINDOW = 3;

/** What the analysis needs to know of a `speak` action. The text is not kept. */
export interface Speech {
  from: string;
  target?: string | undefined;
  tick: number;
  chars: number;
  words: number;
  /** Order within the tick. */
  timing: TimelineMetadata;
}

export function speechOf(action: AgentAction): Speech {
  const content = contentOf(action);
  const { tickSequence, emittedAt } = action.metadata ?? {};
  return {
    from: action.agentId,
    target: extractTarget(action.payload),
    tick: action.tick,
    chars: content.length,
    words: countWords(content),
    timing: {
      actionAtOffsetMs: getTimelineOffset(action.metadata),
      ...(tickSequence !== undefined ? { tickSequence } : {}),
      ...(emittedAt !== undefined ? { emittedAt } : {}),
    },
  };
}

/** Builds the full dialogue analysis from what was said and the conversations. */
export function analyzeDialogue(input: DialogueAnalyzerInput): DialogueAnalysis {
  const replyWindow = input.replyWindow ?? DEFAULT_REPLY_WINDOW;
  const conversations = input.conversations ?? [];
  const agentIds = input.agentIds;

  const speakEvents = collectSpeakEvents(input.speeches, conversations);
  const speakMatrix = buildSpeakMatrix(speakEvents, agentIds);
  const voiceByAgent = computeVoiceShare(speakEvents, agentIds);
  const voiceGini = gini(voiceByAgent.map((v) => v.speaks));
  const avgMessageChars = computeMessageLengthStats(speakEvents, agentIds);
  const conversationStats = computeConversationStats(conversations, agentIds);
  const responseRate = computeResponseRate(speakEvents, agentIds, replyWindow);

  return {
    speakMatrix,
    voiceGini: round4(voiceGini),
    voiceByAgent,
    avgMessageChars,
    conversationStats,
    responseRate,
  };
}

/** One for each recipient of a speech. */
interface SpeakEvent {
  speech: Speech;
  from: string;
  to: string;
  tick: number;
  directed: boolean;
}

function collectSpeakEvents(speeches: readonly Speech[], conversations: Conversation[]): SpeakEvent[] {
  const byAgent = indexConversations(conversations);
  return speeches.flatMap((speech): SpeakEvent[] => {
    const { from, target, tick } = speech;
    const others = target && target !== "*"
      ? [target]
      : findConversationForSpeakerAtTick(from, tick, byAgent)?.participantIds.filter((id) => id !== from);
    return others
      ? others.map((to) => ({ speech, from, to, tick, directed: true }))
      : [{ speech, from, to: "*", tick, directed: false }];
  });
}

function indexConversations(conversations: Conversation[]): Map<string, Conversation[]> {
  const byAgent = new Map<string, Conversation[]>();
  for (const c of conversations) {
    for (const p of c.participantIds) {
      const list = byAgent.get(p) ?? [];
      list.push(c);
      byAgent.set(p, list);
    }
  }
  return byAgent;
}

function findConversationForSpeakerAtTick(
  agentId: string,
  tick: number,
  byAgent: Map<string, Conversation[]>,
): Conversation | undefined {
  const list = byAgent.get(agentId);
  if (!list) return undefined;
  for (const c of list) {
    if (c.startTick > tick) continue;
    // A conversation covers [startTick, ∞) until status=ended: we treat
    // the span as active up to (and including) the end tick or run end.
    return c;
  }
  return undefined;
}

export function contentOf({ payload }: AgentAction): string {
  if (typeof payload === "string") return payload;
  if (payload && typeof payload === "object") {
    const rec = payload as Record<string, unknown>;
    if (typeof rec.content === "string") return rec.content;
  }
  return "";
}

function extractTarget(payload: unknown): string | undefined {
  if (payload && typeof payload === "object") {
    const rec = payload as Record<string, unknown>;
    const t = rec.target ?? rec.to;
    if (typeof t === "string") return t;
  }
  return undefined;
}

function buildSpeakMatrix(events: SpeakEvent[], agentIds: string[]): SpeakEdge[] {
  const known = new Set(agentIds);
  const counts = new Map<string, number>();
  for (const e of events) {
    const from = known.has(e.from) ? e.from : e.from;
    const to = e.to === "*" ? "*" : known.has(e.to) ? e.to : e.to;
    const key = `${from}|${to}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const out: SpeakEdge[] = [];
  for (const [key, count] of counts) {
    const [from, to] = key.split("|");
    if (!from || !to) continue;
    out.push({ from, to, count });
  }
  out.sort((a, b) => b.count - a.count);
  return out;
}

function computeVoiceShare(events: SpeakEvent[], agentIds: string[]): VoiceShare[] {
  const speaks = new Map<string, number>();
  const words = new Map<string, number>();
  for (const { from, words: count } of new Set(events.map((e) => e.speech))) {
    speaks.set(from, (speaks.get(from) ?? 0) + 1);
    words.set(from, (words.get(from) ?? 0) + count);
  }
  return agentIds.map((id) => ({
    agentId: id,
    speaks: speaks.get(id) ?? 0,
    wordsApprox: words.get(id) ?? 0,
  }));
}

function countWords(s: string): number {
  if (!s) return 0;
  return s.trim().split(/\s+/).filter(Boolean).length;
}

function computeMessageLengthStats(
  events: SpeakEvent[],
  agentIds: string[],
): MessageLengthStat[] {
  const perAgent = new Map<string, number[]>();
  for (const { from, chars } of new Set(events.map((e) => e.speech))) {
    const list = perAgent.get(from);
    if (list) list.push(chars);
    else perAgent.set(from, [chars]);
  }
  return agentIds.map((id) => {
    const lens = perAgent.get(id) ?? [];
    if (lens.length === 0) return { agentId: id, avg: 0, stddev: 0 };
    const avg = lens.reduce((a, b) => a + b, 0) / lens.length;
    const variance =
      lens.reduce((a, b) => a + (b - avg) * (b - avg), 0) / lens.length;
    return {
      agentId: id,
      avg: Math.round(avg * 10) / 10,
      stddev: Math.round(Math.sqrt(variance) * 10) / 10,
    };
  });
}

function computeConversationStats(
  conversations: Conversation[],
  _agentIds: string[],
): ConversationStats {
  if (conversations.length === 0) {
    return { total: 0, avgTurns: 0, initiatedBy: {} };
  }
  const totalTurns = conversations.reduce((a, c) => a + (c.turnNumber ?? 0), 0);
  const initiatedBy: Record<string, number> = {};
  for (const c of conversations) {
    initiatedBy[c.initiatorId] = (initiatedBy[c.initiatorId] ?? 0) + 1;
  }
  return {
    total: conversations.length,
    avgTurns: Math.round((totalTurns / conversations.length) * 10) / 10,
    initiatedBy,
  };
}

function computeResponseRate(
  events: SpeakEvent[],
  agentIds: string[],
  window: number,
): ResponseRate[] {
  const sortedByTick = [...events].sort(compareSpeakEvents);
  const speaksOut = new Map<string, number>();
  const repliesReceived = new Map<string, number>();
  const seenOut = new Set<Speech>();
  /** Tick of the next directed message from one agent to another. */
  const nextTick = new Map<string, number>();

  // Backwards, so that the next message of every pair is known.
  for (const e of sortedByTick.reverse()) {
    if (!e.directed || e.to === "*") continue;
    if (!seenOut.has(e.speech)) {
      seenOut.add(e.speech);
      speaksOut.set(e.from, (speaksOut.get(e.from) ?? 0) + 1);
    }
    const answeredAt = nextTick.get(pairKey(e.to, e.from));
    if (answeredAt !== undefined && answeredAt - e.tick <= window) {
      repliesReceived.set(e.from, (repliesReceived.get(e.from) ?? 0) + 1);
    }
    nextTick.set(pairKey(e.from, e.to), e.tick);
  }

  return agentIds.map((id) => {
    const out = speaksOut.get(id) ?? 0;
    const rep = repliesReceived.get(id) ?? 0;
    return {
      agentId: id,
      speaksOut: out,
      repliesReceived: rep,
      rate: out === 0 ? 0 : Math.round((rep / out) * 1000) / 1000,
    };
  });
}

function compareSpeakEvents(a: SpeakEvent, b: SpeakEvent): number {
  const tickDiff = a.tick - b.tick;
  if (tickDiff !== 0) return tickDiff;

  const temporal = compareTimelineMetadata(a.speech.timing, b.speech.timing);
  if (temporal !== 0) return temporal;

  return a.from.localeCompare(b.from) || a.to.localeCompare(b.to);
}

function pairKey(from: string, to: string): string {
  return JSON.stringify([from, to]);
}

function gini(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const total = sorted.reduce((a, b) => a + b, 0);
  if (total === 0) return 0;
  let weighted = 0;
  for (let i = 0; i < n; i++) {
    weighted += (i + 1) * sorted[i]!;
  }
  return (2 * weighted) / (n * total) - (n + 1) / n;
}

function round4(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.round(x * 10000) / 10000;
}
