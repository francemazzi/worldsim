import type { PerceptionDropReason } from "../perception/PerceptionEngine.js";
import type { AgentAction } from "./AgentTypes.js";
import type { TimelineMetadata } from "./TimelineTypes.js";

/** Summary of the entire simulation run. */
export interface SimulationSummary {
  worldId: string;
  totalTicks: number;
  agentCount: number;
  totalEvents: number;
  /** Actions that were not rejected: applied and failed ones. */
  totalActions: number;
  durationMs: number;
  startedAt: string;
  stoppedAt: string;
}

/** A single entry in the key-events timeline. */
export interface TimelineEntry {
  tick: number;
  type: "action" | "status_change" | "rule_violation" | "policy_trigger";
  agentId?: string | undefined;
  description: string;
  data?: unknown | undefined;
  metadata?: TimelineMetadata | undefined;
}

/** Internal state of an agent at the end of a tick. Tick 0 is the state before the first one. */
export interface AgentTickSnapshot {
  tick: number;
  mood: string;
  energy: number;
}

/** Action type distribution for a single agent. */
export interface ActionDistribution {
  speak: number;
  observe: number;
  interact: number;
  tool_call: number;
  finish: number;
  /** Passive acknowledgements emitted by the perception layer. */
  perceive: number;
}

/** What was used at the provider. Reports written before 1.8 do not have it. */
export interface LlmUsageTotals {
  inputTokens: number;
  outputTokens: number;
  /** Requests that reached the provider. */
  physicalRequests: number;
  cacheHits: number;
  /** Requests whose tokens the provider did not report. They are not in the token totals. */
  unknownUsageRequests: number;
}

export interface AgentObservabilityMetrics {
  tokenUsage: {
    tickTokens: number;
    hourTokens: number;
    lifetimeTokens: number;
    tickRequests: number;
    hourRequests: number;
    /** Requests the agent made, with the ones answered by the cache. */
    lifetimeRequests: number;
  } & Partial<LlmUsageTotals>;
  latency: {
    avgMs: number;
    lastMs: number;
    maxMs: number;
  };
  cost: {
    estimated: number;
    currency: string;
    /** Some tokens or prices are unknown: the real cost is higher than `estimated`. */
    incomplete?: boolean | undefined;
  };
  storage?: {
    memoryEntries: number;
    stateSnapshots: number;
    conversations: number;
    consolidatedKnowledge: number;
    estimatedBytes: number;
  } | undefined;
  graph?: {
    relationships: number;
    averageStrength: number;
  } | undefined;
}

/** Per-agent report section. */
export interface AgentReport {
  agentId: string;
  name: string;
  role: string;
  personality: string[];
  actions: ActionDistribution;
  totalActions: number;
  moodTrajectory: AgentTickSnapshot[];
  energyTrajectory: AgentTickSnapshot[];
  statusChanges: { tick: number; from: string; to: string; reason?: string }[];
  observability?: AgentObservabilityMetrics | undefined;
}

/** Relationship state at a given tick. */
export interface RelationshipSnapshot {
  from: string;
  to: string;
  type: string;
  strength: number;
  tick: number;
}

/** Tracks how a relationship evolved during the simulation. */
export interface RelationshipEvolution {
  from: string;
  to: string;
  type: string;
  initialStrength: number;
  finalStrength: number;
  delta: number;
  snapshots: RelationshipSnapshot[];
}

/** Aggregate simulation metrics. */
export interface SimulationMetrics {
  totalInteractions: number;
  totalSpeaks: number;
  totalObservations: number;
  totalToolCalls: number;
  ruleViolations: number;
  statusChanges: number;
  /** Tokens used at the provider, by agents and by the calls of the world itself. */
  totalTokens: number;
  llmUsage?: LlmUsageTotals | undefined;
  /** Turns in which an agent had nothing to decide and did not ask the model. */
  quietTurns?: number | undefined;
  avgLatencyMs: number;
  /** With `incomplete`, some tokens or prices are unknown and the real cost is higher. */
  estimatedCost: { amount: number; currency: string; incomplete?: boolean | undefined };
  /** The sums of `byTick`. Reports before 1.8 do not have them. */
  actions?: Pick<TickTotals, "proposed" | "rejected" | "applied" | "failed"> | undefined;
  byTick?: TickTotals[] | undefined;
  /** The most common mood at the end of each tick. Tick 0 is the start. */
  averageMoodByTick: { tick: number; avgMood: string }[];
  averageEnergyByTick: { tick: number; avgEnergy: number }[];
  /**
   * Realistic Simulation metrics. Present only when the perception layer
   * was active (`WorldConfig.interaction.mode === "perception"`).
   */
  perception?: PerceptionMetrics | undefined;
}

/** A single topic snapshot included in the perception metrics. */
export interface PerceptionTopicSummary {
  id: string;
  label?: string | undefined;
  stimuliCount: number;
  participants: string[];
}

/** What happened in one tick. The sums over all ticks are the totals of the run. */
export interface TickTotals {
  tick: number;
  /** Actions that agents proposed: rejected, applied and failed. Unusable answers are not actions. */
  proposed: number;
  /** Refused before they took effect. Always 0 in `observe` mode, where nothing is refused. */
  rejected: number;
  /** Took effect. The tools that ran in one turn count as one. In `observe` mode also the ones that a control agent then blocked. */
  applied: number;
  /** Tool calls that were allowed, and whose tools all gave an error. */
  failed: number;
  /** Of the actions that were not rejected. */
  speaks: number;
  toolCalls: number;
  /** Events `action:blocked`, `action:warned` and `rule:violation`. */
  violations: number;
  /** Stimuli published, whoever perceived them. */
  stimuli: number;
}

/** Aggregate metrics for the perception/attention/topic layer. */
export interface PerceptionMetrics {
  /** Stimuli published over the whole run, up to the last finished tick. */
  totalStimuli: number;
  /** Stimuli classified by kind. */
  stimuliByKind: Record<string, number>;
  /** Stimuli classified by channel. */
  stimuliByChannel: Record<string, number>;
  /** Number of stimulus ticks retained by the StimulusBus. */
  retainedStimulusTicks: number;
  /** False since 1.8: every tick is counted before its stimuli are evicted. */
  stimulusMetricsLimitedByRetention: boolean;
  /** Stimuli received, over all perceivers and the whole run. */
  received?: number | undefined;
  /**
   * Stimuli not received, over all perceivers and the whole run, by reason.
   * Only the reasons that occurred are listed.
   */
  dropsByReason?: Partial<Record<PerceptionDropReason, number>> | undefined;
  /**
   * The part of `dropsByReason` caused by an agent or a source without a
   * position. Anything above 0 is missing configuration, not silence.
   */
  missingPositionDrops?: number | undefined;
  /** Number of distinct topics opened over the run. */
  totalTopics: number;
  /** Average number of stimuli per topic. */
  avgStimuliPerTopic: number;
  /** Messages spoken by agents: the denominator of the shares below. Reports before 1.8 do not have it. */
  messages?: number | undefined;
  /** How many messages refer to a stimulus. */
  links?: {
    /** The model named the stimulus. */
    explicit: number;
    /** The model named none, and the engine put the strongest percept of the turn. Not a reply. */
    inferred: number;
    /** The explicit links to a stimulus that the speaker had received. */
    verified: number;
  } | undefined;
  /** Share of messages with a link, explicit or inferred. It does not say that they are coherent. */
  referenceRate?: number | undefined;
  /** @deprecated The old name of `referenceRate`. */
  causalCoherence: number;
  /**
   * Share of messages with at least one reply: a message of another agent with a verified link to
   * it. Whether the reply is relevant is not judged.
   */
  replyRate: number;
  /** Average number of participants per topic. */
  avgParticipantsPerTopic: number;
  /**
   * Optional list of topics opened during the run, ordered by activity.
   * Populated by the report generator when the topic tracker is reachable.
   */
  topics?: PerceptionTopicSummary[] | undefined;
}

/* ------------------------------------------------------------------ */
/*  Sociological analysis types                                        */
/* ------------------------------------------------------------------ */

/** Lightweight descriptor for a node in the sociogram. */
export interface AgentNode {
  agentId: string;
  name: string;
  role: string;
  personality: string[];
  profession?: string | undefined;
}

/** Per-agent centrality measures derived from the final relationship graph. */
export interface CentralityScore {
  agentId: string;
  degree: number;
  betweenness: number;
  eigenvector: number;
}

/** Density of the social graph at a given tick. */
export interface DensityPoint {
  tick: number;
  value: number;
}

/** A connected cluster / coalition in the social graph. */
export interface Community {
  id: string;
  members: string[];
  cohesion: number;
}

/** Newman-style assortativity for a categorical attribute. */
export interface HomophilyScore {
  attribute: string;
  assortativity: number;
}

/** A qualitative change in the relationship graph over time. */
export interface RelationshipChange {
  type: "created" | "broken" | "type_changed" | "strengthened" | "weakened";
  from: string;
  to: string;
  tick: number;
  fromType?: string | undefined;
  toType?: string | undefined;
  delta?: number | undefined;
}

/** Aggregated network-level analysis of the run. */
export interface NetworkAnalysis {
  sociogramFinal: {
    nodes: AgentNode[];
    edges: RelationshipSnapshot[];
  };
  centrality: CentralityScore[];
  density: DensityPoint[];
  communities: Community[];
  reciprocity: number;
  homophily: HomophilyScore[];
  relationshipChanges: RelationshipChange[];
}

/** Directed (or broadcast) who-talks-to-whom count. */
export interface SpeakEdge {
  from: string;
  /** Agent id of the addressee or "*" for broadcast. */
  to: string;
  count: number;
}

/** Per-agent volume of spoken communication. */
export interface VoiceShare {
  agentId: string;
  speaks: number;
  wordsApprox: number;
}

/** Per-agent average message length and variance. */
export interface MessageLengthStat {
  agentId: string;
  avg: number;
  stddev: number;
}

/** Aggregate statistics of the ConversationManager, when available. */
export interface ConversationStats {
  total: number;
  avgTurns: number;
  initiatedBy: Record<string, number>;
}

/** How often each agent's direct speaks receive a reply. */
export interface ResponseRate {
  agentId: string;
  speaksOut: number;
  repliesReceived: number;
  rate: number;
}

/** Aggregated dialogical analysis of the run. */
export interface DialogueAnalysis {
  speakMatrix: SpeakEdge[];
  voiceGini: number;
  voiceByAgent: VoiceShare[];
  avgMessageChars: MessageLengthStat[];
  conversationStats: ConversationStats;
  responseRate: ResponseRate[];
}

/** Aggregates measured on a time window. */
export interface ShockWindowStats {
  avgMood: string;
  avgEnergy: number;
  speakRate: number;
  violationRate: number;
  toolCallRate: number;
}

/** Deltas between post- and pre-trigger windows. */
export interface ShockDeltas {
  avgEnergy: number;
  speakRate: number;
  violationRate: number;
  toolCallRate: number;
  moodChanged: boolean;
}

/** Measures the impact of a policy trigger on the community. */
export interface PolicyShockAnalysis {
  triggerTick: number;
  windowTicks: number;
  description?: string | undefined;
  /** Null when the trigger is at tick 1: there is no tick before it. */
  pre: ShockWindowStats | null;
  post: ShockWindowStats;
  /** Null without `pre`. */
  deltas: ShockDeltas | null;
  recoveryTicks: number | null;
}

/** Reaction archetype for an agent after the policy shock. */
export type ReactionArchetype =
  | "compliant"
  | "skeptic"
  | "resistant"
  | "apathetic";

/** Agent archetype with rationale derived from heuristics. */
export interface AgentArchetype {
  agentId: string;
  archetype: ReactionArchetype;
  score: number;
  rationale: string;
  subScores: Record<ReactionArchetype, number>;
}

/** Per-tick correlation of mood shift with neighborhood valence. */
export interface ContagionPoint {
  tick: number;
  correlationNeighbors: number;
}

/** Variance of mood valence across agents at a tick. */
export interface MoodVariancePoint {
  tick: number;
  variance: number;
}

/** Aggregated archetype analysis of the run. */
export interface ArchetypeAnalysis {
  perAgent: AgentArchetype[];
  emotionalContagion: ContagionPoint[];
  moodVarianceByTick: MoodVariancePoint[];
}

/** A single arc phase description produced by the LLM narrator. */
export interface NarrativeArc {
  phase: "pre" | "trigger" | "post" | "full";
  summary: string;
}

/** Per-agent narrative summary. */
export interface AgentArc {
  agentId: string;
  arc: string;
}

/** An emblematic quote extracted from the timeline. */
export interface NarrativeQuote {
  agentId: string;
  tick: number;
  content: string;
  tag: string;
}

/** Dominant topic descriptor derived from the perception layer. */
export interface NarrativeTopicSummary {
  id: string;
  label?: string | undefined;
  stimuliCount: number;
  participants: string[];
}

/** A single moment when an agent's need crossed its critical threshold. */
export interface CriticalNeedMoment {
  agentId: string;
  needId: string;
  tick: number;
}

/**
 * Qualitative-but-deterministic insights derived from the perception
 * layer. Always computable without an LLM call; produced even when no
 * API key is configured so the dashboard can render them.
 */
export interface PerceptionInsights {
  /** Topics with the largest stimulus volume, sorted descending. */
  dominantTopics: NarrativeTopicSummary[];
  /**
   * Ratio of passive `perceive` actions over the sum of `perceive +
   * speak`. Higher values indicate "quiet, attentive" runs; values close
   * to zero indicate dense chatter.
   */
  silenceRatio: number;
  /** Ticks/agents where a need crossed its critical threshold. */
  criticalNeedMoments: CriticalNeedMoment[];
}

/** Qualitative narrative section produced by an LLM (opt-in). */
export interface NarrativeReport {
  arc: NarrativeArc[];
  perAgentArc: AgentArc[];
  quotes: NarrativeQuote[];
  /**
   * Perception-aware insights. Populated whenever the source
   * `SimulationReport` carries perception metrics, even without an LLM.
   */
  perceptionInsights?: PerceptionInsights | undefined;
  generatedAt: string;
}

/** The complete simulation report. */
export interface SimulationReport {
  summary: SimulationSummary;
  timeline: TimelineEntry[];
  agents: AgentReport[];
  relationships: RelationshipEvolution[];
  metrics: SimulationMetrics;
  /** Every action that was not rejected. Empty when the report plugin has an `actionLog`. */
  rawActions: AgentAction[];
  /** Network / graph analysis (optional, populated when relationships exist). */
  network?: NetworkAnalysis | undefined;
  /** Dialogical analysis (optional, populated when speak actions exist). */
  dialogue?: DialogueAnalysis | undefined;
  /** Policy shock analysis (optional, only when a policy_trigger entry exists). */
  shock?: PolicyShockAnalysis | null | undefined;
  /** Reaction archetypes (optional, heuristic-based). */
  archetypes?: ArchetypeAnalysis | undefined;
  /** Qualitative narrative produced by an LLM (optional, opt-in). */
  narrative?: NarrativeReport | null | undefined;
}

export interface TopicInsight {
  topic: string;
  evidence: string;
  trend: "rising" | "stable" | "falling";
  confidence: number;
}

export interface LiveReportResponse {
  ready: boolean;
  worldId: string;
  runId: string;
  status: "idle" | "running" | "paused" | "stopped";
  tick: number;
  updatedAt: string;
  report: SimulationReport | null;
}

export interface StoredRunSummary {
  runId: string;
  worldId: string;
  status: "running" | "paused" | "stopped";
  startedAt: string;
  stoppedAt?: string | undefined;
  tick: number;
  totalActions: number;
  totalAgents: number;
  /** Why it did not reach its end. */
  error?: string | undefined;
  /** The run it shares its first ticks with. */
  branch?: { runId: string; afterTick: number; name: string } | undefined;
  /** Studio can repeat it up to a tick and go on in another way. */
  canBranch?: boolean | undefined;
}

export interface ReportCompareResponse {
  runIds: string[];
  worlds: string[];
  metrics: {
    totalActionsDelta: number;
    totalToolCallsDelta: number;
    totalSpeaksDelta: number;
    averageEnergyDelta: number;
    ruleViolationsDelta: number;
    totalTokensDelta: number;
    avgLatencyDelta: number;
    estimatedCostDelta: number;
  };
}
