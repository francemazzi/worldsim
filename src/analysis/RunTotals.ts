import type { PerceptionEngine } from "../perception/PerceptionEngine.js";
import type { StimulusBus } from "../perception/StimulusBus.js";
import type { TopicTracker } from "../perception/TopicTracker.js";
import type { AgentAction } from "../types/AgentTypes.js";
import type { PerceptionMetrics, TickTotals } from "../types/ReportTypes.js";
import type { Stimulus } from "../types/StimulusTypes.js";
import { contentOf, speechOf, type Speech } from "./DialogueAnalyzer.js";

interface TopicTotals {
  label?: string | undefined;
  stimuliCount: number;
  participants: Set<string>;
}

/**
 * Totals of a run, added up tick by tick. They do not depend on how many ticks of stimuli or how
 * many events the engine keeps.
 */
export class RunTotals {
  private readonly ticks = new Map<number, TickTotals>();
  readonly speeches: Speech[] = [];
  readonly questionsByAgent = new Map<string, number>();
  /** Turns in which nobody asked the model. */
  quietTurns = 0;
  private readonly counted = new WeakSet<Stimulus>();
  private readonly answered = new WeakSet<Stimulus>();
  private readonly byKind: Record<string, number> = {};
  private readonly byChannel: Record<string, number> = {};
  private readonly topics = new Map<string, TopicTotals>();
  private readonly speech = { messages: 0, explicit: 0, inferred: 0, verified: 0, answered: 0 };

  /** An action that was allowed. A tool call whose tools all gave an error has failed. */
  countAction(action: AgentAction): void {
    const totals = this.at(action.tick);
    totals.proposed++;
    if (hasFailed(action)) totals.failed++;
    else totals.applied++;
    if (action.actionType === "tool_call") totals.toolCalls++;
    if (isQuiet(action)) this.quietTurns++;
    if (action.actionType !== "speak") return;
    totals.speaks++;
    this.speeches.push(speechOf(action));
    if (contentOf(action).includes("?")) {
      this.questionsByAgent.set(action.agentId, (this.questionsByAgent.get(action.agentId) ?? 0) + 1);
    }
  }

  countRejection(tick: number): void {
    const totals = this.at(tick);
    totals.proposed++;
    totals.rejected++;
  }

  countViolation(tick: number): void {
    this.at(tick).violations++;
  }

  /** Counts the stimuli published since the last call. The engine must still keep them. */
  async countStimuli(bus: StimulusBus, perception: PerceptionEngine, topics: TopicTracker): Promise<void> {
    const kept = bus.getRetainedTicks().flatMap((tick) => bus.getForTick(tick));
    const byId = new Map(kept.map((stimulus) => [stimulus.id, stimulus]));
    for (const stimulus of kept) {
      if (this.counted.has(stimulus)) continue;
      this.counted.add(stimulus);
      this.at(stimulus.tick).stimuli++;
      this.byKind[stimulus.kind] = (this.byKind[stimulus.kind] ?? 0) + 1;
      this.byChannel[stimulus.channel] = (this.byChannel[stimulus.channel] ?? 0) + 1;
      if (stimulus.kind !== "speech") continue;
      this.countTopic(stimulus, topics);
      if (stimulus.source.kind === "agent") await this.countMessage(stimulus, byId, perception);
    }
  }

  private countTopic({ topicId, source }: Stimulus, topics: TopicTracker): void {
    if (!topicId) return;
    let topic = this.topics.get(topicId);
    if (!topic) this.topics.set(topicId, topic = { stimuliCount: 0, participants: new Set() });
    topic.stimuliCount++;
    topic.participants.add(source.id);
    topic.label = topics.getTopic(topicId)?.label ?? topic.label;
  }

  private async countMessage(
    message: Stimulus, byId: ReadonlyMap<string, Stimulus>, perception: PerceptionEngine,
  ): Promise<void> {
    this.speech.messages++;
    if (!message.causedByStimulusId) return;
    if (message.metadata?.["inResponseToInferred"]) {
      this.speech.inferred++;
      return;
    }
    this.speech.explicit++;
    const antecedent = byId.get(message.causedByStimulusId);
    if (!antecedent || !await perception.wasDelivered(message.source.id, antecedent)) return;
    this.speech.verified++;
    if (antecedent.kind !== "speech" || antecedent.source.kind !== "agent" || this.answered.has(antecedent)) return;
    this.answered.add(antecedent);
    this.speech.answered++;
  }

  byTick(): TickTotals[] {
    return [...this.ticks.values()].sort((a, b) => a.tick - b.tick).map((totals) => ({ ...totals }));
  }

  sum(key: Exclude<keyof TickTotals, "tick">): number {
    let total = 0;
    for (const totals of this.ticks.values()) total += totals[key];
    return total;
  }

  perception(): Pick<PerceptionMetrics,
    "totalStimuli" | "stimuliByKind" | "stimuliByChannel" | "totalTopics" | "avgStimuliPerTopic" | "avgParticipantsPerTopic"
    | "topics" | "messages" | "links" | "referenceRate" | "causalCoherence" | "replyRate"> {
    const topics = [...this.topics].map(([id, { label, stimuliCount, participants }]) => ({
      id, ...(label ? { label } : {}), stimuliCount, participants: [...participants],
    })).sort((a, b) => b.stimuliCount - a.stimuliCount);
    const perTopic = (count: (topic: (typeof topics)[number]) => number): number =>
      topics.length > 0 ? Math.round((topics.reduce((sum, t) => sum + count(t), 0) / topics.length) * 100) / 100 : 0;
    const { messages, explicit, inferred, verified, answered } = this.speech;
    const share = (count: number): number => (messages > 0 ? Math.round((count / messages) * 1000) / 1000 : 0);
    return {
      totalStimuli: this.sum("stimuli"),
      stimuliByKind: { ...this.byKind },
      stimuliByChannel: { ...this.byChannel },
      totalTopics: topics.length,
      avgStimuliPerTopic: perTopic((topic) => topic.stimuliCount),
      avgParticipantsPerTopic: perTopic((topic) => topic.participants.length),
      ...(topics.length > 0 ? { topics } : {}),
      messages,
      links: { explicit, inferred, verified },
      referenceRate: share(explicit + inferred),
      causalCoherence: share(explicit + inferred),
      replyRate: share(answered),
    };
  }

  private at(tick: number): TickTotals {
    let totals = this.ticks.get(tick);
    if (!totals) {
      totals = { tick, proposed: 0, rejected: 0, applied: 0, failed: 0, speaks: 0, toolCalls: 0, violations: 0, stimuli: 0 };
      this.ticks.set(tick, totals);
    }
    return totals;
  }
}

function hasFailed({ actionType, payload }: AgentAction): boolean {
  if (actionType !== "tool_call") return false;
  const { toolResults } = (payload ?? {}) as { toolResults?: unknown };
  return Array.isArray(toolResults) && toolResults.length > 0
    && toolResults.every((result) => typeof result === "object" && result !== null && "error" in result);
}

function isQuiet({ payload }: AgentAction): boolean {
  const status = (payload as { status?: unknown } | undefined)?.status;
  return status === "quiet" || status === "resting";
}
