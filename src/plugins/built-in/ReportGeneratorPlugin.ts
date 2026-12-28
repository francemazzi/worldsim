import type { WorldSimPlugin } from "../../types/PluginTypes.js";
import type { AgentAction, AgentControlEvent, AgentStatus } from "../../types/AgentTypes.js";
import type { WorldContext } from "../../types/WorldTypes.js";
import type { RulesContext } from "../../types/RulesTypes.js";
import type { InterventionRecord } from "../../types/InterventionTypes.js";
import type { WorldEngine } from "../../engine/WorldEngine.js";
import type {
  SimulationReport,
  AgentReport,
  AgentTickSnapshot,
  ActionDistribution,
  TimelineEntry,
  RelationshipEvolution,
  RelationshipSnapshot,
  LlmUsageTotals,
  PerceptionMetrics,
  SimulationMetrics,
  AgentNode,
} from "../../types/ReportTypes.js";
import type { TokenPriceConfig } from "../../types/PrivacyTypes.js";
import type { TokenUsage } from "../../types/ScheduleTypes.js";
import { averageLatencyMs, costOf, WORLD_USAGE_ID } from "../../llm/usage.js";
import type { GraphStore, Relationship } from "../../types/GraphTypes.js";
import { analyzeNetwork } from "../../analysis/NetworkAnalyzer.js";
import { analyzeDialogue } from "../../analysis/DialogueAnalyzer.js";
import { analyzeShock } from "../../analysis/ShockAnalyzer.js";
import { analyzeArchetypes } from "../../analysis/ArchetypeAnalyzer.js";
import type { ActionLog } from "../../analysis/ActionLog.js";
import { GraphHistory, type GraphSnapshot } from "../../analysis/GraphHistory.js";
import { RunTotals } from "../../analysis/RunTotals.js";
import {
  compareAgentActionsByTimeline,
  compareTimelineMetadata,
} from "../../engine/IntraTickTimeline.js";

export interface ReportGeneratorOptions {
  engine: WorldEngine;
  /** Maximum timeline entries to keep. Default 500. */
  maxTimelineEntries?: number | undefined;
  /** Interval in ticks between graph snapshots (default 5). The start and the end always have one. */
  graphSnapshotEveryTicks?: number | undefined;
  /** Window size (in ticks) used by the shock analyzer. Default 5. */
  shockWindowTicks?: number | undefined;
  /**
   * Where to write the single actions, for example a `FileActionLog`. The report then has the same
   * metrics and an empty `rawActions`: read the actions from the log. Without it they stay in memory.
   */
  actionLog?: ActionLog | undefined;
}

interface AgentCollector {
  agentId: string;
  name: string;
  role: string;
  personality: string[];
  profession?: string | undefined;
  actions: ActionDistribution;
  totalActions: number;
  moodTrajectory: AgentTickSnapshot[];
  energyTrajectory: AgentTickSnapshot[];
  statusChanges: { tick: number; from: string; to: string; reason?: string }[];
}

interface PolicyTrigger {
  tick: number;
  description?: string | undefined;
}

/**
 * Creates a ReportGeneratorPlugin that collects simulation data and produces
 * a SimulationReport when the world stops.
 */
export function reportGeneratorPlugin(options: ReportGeneratorOptions) {
  const maxTimeline = options.maxTimelineEntries ?? 500;
  const snapshotInterval = options.graphSnapshotEveryTicks ?? 5;
  const shockWindow = options.shockWindowTicks ?? 5;

  let report: SimulationReport | null = null;
  let startTime = 0;
  const timeline: TimelineEntry[] = [];
  /** With an action log, only the ones not written yet. */
  let actions: AgentAction[] = [];
  const collectors = new Map<string, AgentCollector>();
  let totalEvents = 0;
  let graph = new GraphHistory();
  const averageMoodByTick: SimulationMetrics["averageMoodByTick"] = [];
  const averageEnergyByTick: SimulationMetrics["averageEnergyByTick"] = [];
  let totals = new RunTotals();
  let lastMeasuredTick = -1;
  let policyTrigger: PolicyTrigger | null = null;

  function ensureCollector(agentId: string): AgentCollector {
    let c = collectors.get(agentId);
    if (!c) {
      const agent = options.engine.getAgent(agentId);
      const profile = agent?.getProfile();
      c = {
        agentId,
        name: profile?.name ?? agentId,
        role: agent?.role ?? "person",
        personality: profile?.personality ?? [],
        profession: (profile as unknown as { profession?: string } | undefined)?.profession,
        actions: { speak: 0, observe: 0, interact: 0, tool_call: 0, finish: 0, perceive: 0 },
        totalActions: 0,
        moodTrajectory: [],
        energyTrajectory: [],
        statusChanges: [],
      };
      collectors.set(agentId, c);
    }
    return c;
  }

  function addTimeline(entry: TimelineEntry): void {
    if (timeline.length < maxTimeline) {
      timeline.push(entry);
    }
  }

  function snapshotAgents(tick: number): void {
    const moods = new Map<string, number>();
    let energySum = 0;
    let count = 0;
    for (const id of Object.keys(options.engine.getAgentStatuses())) {
      const agent = options.engine.getAgent(id);
      if (!agent) continue;
      const { mood, energy } = agent.getInternalState();
      const c = ensureCollector(id);
      const snap: AgentTickSnapshot = { tick, mood, energy };
      c.moodTrajectory.push(snap);
      c.energyTrajectory.push(snap);
      moods.set(mood, (moods.get(mood) ?? 0) + 1);
      energySum += energy;
      count++;
    }
    if (count === 0) return;
    const [avgMood] = [...moods].reduce((most, mood) => (mood[1] > most[1] ? mood : most));
    averageMoodByTick.push({ tick, avgMood });
    averageEnergyByTick.push({ tick, avgEnergy: Math.round((energySum / count) * 10) / 10 });
  }

  async function captureGraphSnapshot(tick: number): Promise<void> {
    const { graphStore } = options.engine.getConfig();
    if (graphStore) graph.add(tick, await dumpAllRelationships(graphStore, [...collectors.keys()]));
  }

  async function writeActions(): Promise<void> {
    if (!options.actionLog || actions.length === 0) return;
    const written = actions.length;
    await options.actionLog.append(actions);
    actions = actions.slice(written);
  }

  options.engine.on("event", (event) => {
    totalEvents++;
    if (!isViolationEvent(event.type)) return;
    totals.countViolation(event.tick);
    const payload = event.payload as { reason?: string; suggestion?: string } | undefined;
    addTimeline({
      tick: event.tick,
      type: "rule_violation",
      agentId: event.agentId,
      description: `${event.agentId ?? "unknown"}: ${event.type} — ${payload?.reason ?? payload?.suggestion ?? ""}`,
      data: { eventType: event.type, ...(payload ?? {}) },
    });
  });

  /** Measures the world once for each tick, when everything in it has taken effect. */
  async function measure(tick: number, withGraph: boolean): Promise<void> {
    const { engine } = options;
    await totals.countStimuli(engine.getStimulusBus(), engine.getPerceptionEngine(), engine.getTopicTracker());
    if (tick > lastMeasuredTick) snapshotAgents(tick);
    lastMeasuredTick = Math.max(lastMeasuredTick, tick);
    if (withGraph && graph.lastTick !== tick) await captureGraphSnapshot(tick);
    await writeActions();
  }

  function buildReport(ctx: WorldContext): SimulationReport {
    const stopTime = Date.now();

    const pricing: TokenPriceConfig | undefined = options.engine.getConfig().observability?.pricing;
    const agentReports: AgentReport[] = [];
    const currency = pricing?.currency ?? "USD";
    for (const c of collectors.values()) {
      const usage = options.engine.getTokenUsage(c.agentId);
      const cost = costOf(usage?.byModel ?? {}, pricing);
      agentReports.push({
        agentId: c.agentId,
        name: c.name,
        role: c.role,
        personality: c.personality,
        actions: { ...c.actions },
        totalActions: c.totalActions,
        moodTrajectory: [...c.moodTrajectory],
        energyTrajectory: [...c.energyTrajectory],
        statusChanges: [...c.statusChanges],
        observability: {
          tokenUsage: {
            tickTokens: usage?.tickTokens ?? 0,
            hourTokens: usage?.hourTokens ?? 0,
            lifetimeTokens: usage?.lifetimeTokens ?? 0,
            tickRequests: usage?.tickRequests ?? 0,
            hourRequests: usage?.hourRequests ?? 0,
            lifetimeRequests: usage?.lifetimeRequests ?? 0,
            ...sumUsage(usage ? [usage] : []),
          },
          latency: {
            avgMs: averageLatencyMs(usage),
            lastMs: usage?.lastLatencyMs ?? 0,
            maxMs: usage?.maxLatencyMs ?? 0,
          },
          cost: {
            estimated: roundCost(cost.amount),
            currency,
            incomplete: cost.incomplete,
          },
        },
      });
    }

    const relationships = buildRelationshipEvolutions(graph.snapshots());

    const totalSpeaks = agentReports.reduce((s, a) => s + a.actions.speak, 0);
    const totalObservations = agentReports.reduce((s, a) => s + a.actions.observe, 0);
    const totalToolCalls = agentReports.reduce((s, a) => s + a.actions.tool_call, 0);
    const totalInteractions = agentReports.reduce((s, a) => s + a.actions.interact, 0);
    const statusChanges = agentReports.reduce((s, a) => s + a.statusChanges.length, 0);

    const usages = [...collectors.keys(), WORLD_USAGE_ID]
      .map((id) => options.engine.getTokenUsage(id))
      .filter((usage) => usage !== undefined);
    const llmUsage = sumUsage(usages);
    const totalLatencyMs = usages.reduce((sum, usage) => sum + usage.totalLatencyMs, 0);
    const costs = usages.map((usage) => costOf(usage.byModel, pricing));

    const metrics: SimulationMetrics = {
      totalInteractions,
      totalSpeaks,
      totalObservations,
      totalToolCalls,
      ruleViolations: totals.sum("violations"),
      statusChanges,
      totalTokens: llmUsage.inputTokens + llmUsage.outputTokens,
      llmUsage,
      quietTurns: totals.quietTurns,
      avgLatencyMs: llmUsage.physicalRequests > 0
        ? Math.round((totalLatencyMs / llmUsage.physicalRequests) * 10) / 10
        : 0,
      estimatedCost: {
        amount: roundCost(costs.reduce((sum, cost) => sum + cost.amount, 0)),
        currency,
        incomplete: costs.some((cost) => cost.incomplete),
      },
      actions: {
        proposed: totals.sum("proposed"),
        rejected: totals.sum("rejected"),
        applied: totals.sum("applied"),
        failed: totals.sum("failed"),
      },
      byTick: totals.byTick(),
      averageMoodByTick: [...averageMoodByTick],
      averageEnergyByTick: [...averageEnergyByTick],
    };

    const perceptionMetrics = computePerceptionMetrics(options.engine, totals);
    if (perceptionMetrics) metrics.perception = perceptionMetrics;

    const baseReport: SimulationReport = {
      summary: {
        worldId: ctx.worldId,
        totalTicks: ctx.tickCount,
        agentCount: agentReports.length,
        totalEvents,
        totalActions: totals.sum("applied") + totals.sum("failed"),
        durationMs: stopTime - startTime,
        startedAt: ctx.startedAt.toISOString(),
        stoppedAt: new Date(stopTime).toISOString(),
      },
      timeline: [...timeline].sort(compareTimelineEntries),
      agents: agentReports,
      relationships,
      metrics,
      rawActions: options.actionLog ? [] : [...actions].sort(compareAgentActionsByTimeline),
    };

    const nodes = buildAgentNodes(agentReports, collectors);
    const finalGraph = graph.at(Infinity)?.relationships ?? [];
    const initialGraph = graph.at(graph.firstTick ?? 0)?.relationships ?? [];

    if (finalGraph.length > 0 || nodes.length > 0) {
      baseReport.network = analyzeNetwork({
        finalRelationships: finalGraph,
        initialRelationships: initialGraph,
        snapshotsByTick: graph.snapshots(),
        nodes,
      });
    }

    const conversations = options.engine.getConversationManager().getAll();
    const personAgents = agentReports.filter((a) => a.role !== "control");
    if (totalSpeaks > 0 || conversations.length > 0) {
      baseReport.dialogue = analyzeDialogue({
        speeches: totals.speeches,
        conversations,
        agentIds: personAgents.map((a) => a.agentId),
      });
    }

    if (policyTrigger) {
      baseReport.shock = analyzeShock({
        triggerTick: policyTrigger.tick,
        description: policyTrigger.description,
        windowTicks: shockWindow,
        byTick: totals.byTick(),
        agents: agentReports,
        totalTicks: ctx.tickCount,
      });
    } else {
      baseReport.shock = null;
    }

    if (personAgents.length > 0) {
      baseReport.archetypes = analyzeArchetypes({
        agents: agentReports,
        questionsByAgent: totals.questionsByAgent,
        graphSnapshotsByTick: graph.snapshots(),
        totalTicks: ctx.tickCount,
        ...(policyTrigger ? { triggerTick: policyTrigger.tick } : {}),
      });
    }

    // Narrative remains opt-in; populated lazily by the API.
    baseReport.narrative = null;

    return baseReport;
  }

  function recordPolicyTrigger(tick: number, description?: string): void {
    policyTrigger = { tick, description };
    addTimeline({
      tick,
      type: "policy_trigger",
      description: description ?? `Policy trigger at tick ${tick}`,
      data: { description },
    });
  }

  const plugin: WorldSimPlugin = {
    name: "report-generator",
    version: "1.1.0",
    parallel: true,

    async onBootstrap(_ctx: WorldContext, _rules: RulesContext): Promise<void> {
      startTime = Date.now();
      report = null;
      timeline.length = 0;
      actions = [];
      averageMoodByTick.length = 0;
      averageEnergyByTick.length = 0;
      collectors.clear();
      graph = new GraphHistory();
      totals = new RunTotals();
      lastMeasuredTick = -1;
      policyTrigger = null;

      const statuses = options.engine.getAgentStatuses();
      for (const id of Object.keys(statuses)) {
        ensureCollector(id);
      }
    },

    async onWorldTick(tick: number): Promise<void> {
      if (lastMeasuredTick < 0) await measure(tick - 1, true);
    },

    async afterTick(tick: number): Promise<void> {
      await measure(tick, tick % snapshotInterval === 0);
    },

    async onRejected(action: AgentAction): Promise<void> {
      totals.countRejection(action.tick);
    },

    async afterCommit(action: AgentAction): Promise<void> {
      actions.push(action);
      totals.countAction(action);
      const c = ensureCollector(action.agentId);
      c.totalActions++;
      const aType = action.actionType as keyof ActionDistribution;
      if (aType in c.actions) {
        c.actions[aType]++;
      }

      if (action.actionType === "speak") {
        const payload = action.payload as { content?: string } | undefined;
        addTimeline({
          tick: action.tick,
          type: "action",
          agentId: action.agentId,
          description: `${c.name}: ${typeof payload?.content === "string" ? payload.content.slice(0, 120) : "spoke"}`,
          ...(action.metadata ? { metadata: action.metadata } : {}),
        });
      }
    },

    async onAgentStatusChange(
      event: AgentControlEvent,
      oldStatus: AgentStatus,
      newStatus: AgentStatus,
    ): Promise<void> {
      const c = ensureCollector(event.agentId);
      c.statusChanges.push({
        tick: event.tick,
        from: oldStatus,
        to: newStatus,
        ...(event.reason != null ? { reason: event.reason } : {}),
      });

      addTimeline({
        tick: event.tick,
        type: "status_change",
        agentId: event.agentId,
        description: `${c.name}: ${oldStatus} -> ${newStatus}${event.reason ? ` (${event.reason})` : ""}`,
      });
    },

    async onInterventionApplied(record: InterventionRecord): Promise<void> {
      recordPolicyTrigger(
        record.tick,
        record.publicEvent?.text ?? `Intervention ${record.interventionId}`,
      );
    },

    async onWorldStop(ctx: WorldContext): Promise<void> {
      await measure(ctx.tickCount, true);
      report = buildReport(ctx);
    },
  };

  return {
    plugin,
    /** Returns the final report after stop, or a live partial report while running. */
    getReport(): SimulationReport | null {
      if (report) return report;
      if (startTime === 0 || collectors.size === 0) return null;
      return buildReport(options.engine.getContext());
    },
    /** The relationships in the last snapshot taken up to a tick. Rebuilt at each call. */
    getGraphAt(tick: number): Relationship[] {
      return graph.at(tick)?.relationships ?? [];
    },
    /**
     * Records a policy trigger event that downstream analyzers can use to
     * build the pre/post shock comparison. Multiple calls overwrite the
     * previous trigger (only the most recent is analyzed). Interventions are
     * recorded without calling this.
     */
    recordPolicyTrigger,
  };
}

function compareTimelineEntries(a: TimelineEntry, b: TimelineEntry): number {
  const tickDiff = a.tick - b.tick;
  if (tickDiff !== 0) return tickDiff;

  const temporal = compareTimelineMetadata(a.metadata, b.metadata);
  if (temporal !== 0) return temporal;

  return a.description.localeCompare(b.description);
}

function roundCost(amount: number): number {
  return Math.round(amount * 10000) / 10000;
}

function sumUsage(usages: readonly TokenUsage[]): LlmUsageTotals {
  const totals: LlmUsageTotals = {
    inputTokens: 0, outputTokens: 0, physicalRequests: 0, cacheHits: 0, unknownUsageRequests: 0,
  };
  for (const usage of usages) {
    totals.cacheHits += usage.cacheHits;
    for (const model of Object.values(usage.byModel)) {
      totals.inputTokens += model.inputTokens;
      totals.outputTokens += model.outputTokens;
      totals.physicalRequests += model.requests;
      totals.unknownUsageRequests += model.unknownUsageRequests;
    }
  }
  return totals;
}

function isViolationEvent(type: string): boolean {
  return (
    type === "action:blocked"
    || type === "action:warned"
    || type === "rule:violation"
  );
}

/**
 * Since GraphStore only exposes per-agent queries, we dump the full graph
 * by querying each known agent and deduping edges by (from, to, type).
 */
async function dumpAllRelationships(
  store: GraphStore,
  agentIds: string[],
): Promise<Relationship[]> {
  const seen = new Map<string, Relationship>();
  for (const id of agentIds) {
    try {
      const rels = await store.getRelationships({ agentId: id });
      for (const r of rels) {
        seen.set(`${r.from}|${r.to}|${r.type}`, r);
      }
    } catch {
      // Ignore store errors on individual agents.
    }
  }
  return [...seen.values()];
}

function buildRelationshipEvolutions(
  snapshots: Iterable<GraphSnapshot>,
): RelationshipEvolution[] {
  const byKey = new Map<string, { first: Relationship; last: Relationship; snaps: RelationshipSnapshot[] }>();

  for (const snap of snapshots) {
    for (const rel of snap.relationships) {
      const key = `${rel.from}|${rel.to}|${rel.type}`;
      let entry = byKey.get(key);
      if (!entry) {
        entry = { first: rel, last: rel, snaps: [] };
        byKey.set(key, entry);
      }
      entry.last = rel;
      entry.snaps.push({
        from: rel.from,
        to: rel.to,
        type: rel.type,
        strength: rel.strength,
        tick: snap.tick,
      });
    }
  }

  const result: RelationshipEvolution[] = [];
  for (const entry of byKey.values()) {
    result.push({
      from: entry.first.from,
      to: entry.first.to,
      type: entry.first.type,
      initialStrength: entry.first.strength,
      finalStrength: entry.last.strength,
      delta: Math.round((entry.last.strength - entry.first.strength) * 10000) / 10000,
      snapshots: entry.snaps,
    });
  }
  result.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
  return result;
}

function buildAgentNodes(
  agentReports: AgentReport[],
  collectors: Map<string, AgentCollector>,
): AgentNode[] {
  return agentReports
    .filter((a) => a.role !== "control")
    .map((a) => {
      const c = collectors.get(a.agentId);
      const node: AgentNode = {
        agentId: a.agentId,
        name: a.name,
        role: a.role,
        personality: [...a.personality],
      };
      if (c?.profession) node.profession = c.profession;
      return node;
    });
}

/**
 * Computes aggregate perception/topic metrics. In perception mode this emits
 * even when no topic was opened, so entity-only/ambient simulations still
 * expose stimulus diagnostics.
 */
function computePerceptionMetrics(engine: WorldEngine, totals: RunTotals): PerceptionMetrics | undefined {
  const perceived = totals.perception();
  if (engine.getConfig().interaction?.mode !== "perception" && perceived.totalStimuli === 0) return undefined;
  const { received, drops } = engine.getPerceptionEngine().getReceptionStats();
  return {
    ...perceived,
    retainedStimulusTicks: engine.getStimulusBus().getRetainedTicks().length,
    stimulusMetricsLimitedByRetention: false,
    received,
    dropsByReason: drops,
    missingPositionDrops: (drops.no_location ?? 0) + (drops.no_source_location ?? 0),
  };
}
