import type {
  AgentArchetype,
  AgentReport,
  ArchetypeAnalysis,
  ContagionPoint,
  MoodVariancePoint,
  ReactionArchetype,
} from "../types/ReportTypes.js";
import type { GraphSnapshot } from "./GraphHistory.js";
import { moodValence } from "./moodValence.js";

export interface ArchetypeAnalyzerInput {
  /** Per-agent report. */
  agents: AgentReport[];
  /** How many messages of each agent contain a question. */
  questionsByAgent: ReadonlyMap<string, number>;
  /** Snapshots of the graph ordered by tick (for neighbor lookup). Read once. */
  graphSnapshotsByTick: Iterable<GraphSnapshot>;
  /** Total ticks of the run. */
  totalTicks: number;
  /** Optional trigger tick to contextualize archetypes around a policy event. */
  triggerTick?: number | undefined;
}

const ARCHETYPE_LIST: ReactionArchetype[] = [
  "compliant",
  "skeptic",
  "resistant",
  "apathetic",
];

export function analyzeArchetypes(input: ArchetypeAnalyzerInput): ArchetypeAnalysis {
  const perAgent: AgentArchetype[] = [];
  const agentsToAnalyze = input.agents.filter((a) => a.role !== "control");
  for (const agent of agentsToAnalyze) {
    perAgent.push(scoreAgent(agent, input));
  }
  const valences = agentsToAnalyze.map(valencesByTick);
  const emotionalContagion = computeEmotionalContagion(agentsToAnalyze, valences, input.graphSnapshotsByTick);
  const moodVarianceByTick = computeMoodVariance(valences, input.totalTicks);

  return { perAgent, emotionalContagion, moodVarianceByTick };
}

function scoreAgent(agent: AgentReport, input: ArchetypeAnalyzerInput): AgentArchetype {
  const totalActions = agent.totalActions || 1;

  // Compliant: many tool calls, no violations, low mood shift after trigger.
  const toolRatio = agent.actions.tool_call / totalActions;
  // A status change with a reason stands for a violation: those are not counted by agent.
  const violations = agent.statusChanges.filter((s) => s.reason).length;
  const moodSwing = computeMoodSwing(agent, input.triggerTick);
  const compliant = clamp01(
    0.5 * toolRatio + 0.3 * (violations === 0 ? 1 : 0) + 0.2 * (1 - moodSwing),
  );

  // Skeptic: many observe, question marks in speech content, mood near neutral.
  const observeRatio = agent.actions.observe / totalActions;
  const questionRatio = (input.questionsByAgent.get(agent.agentId) ?? 0) / Math.max(1, agent.actions.speak);
  const neutralMoodRatio = agent.moodTrajectory.filter((s) => Math.abs(moodValence(s.mood)) < 0.2).length
    / Math.max(1, agent.moodTrajectory.length);
  const skeptic = clamp01(
    0.4 * observeRatio + 0.4 * Math.min(questionRatio, 1) + 0.2 * neutralMoodRatio,
  );

  // Resistant: status changes with reason, violations, negative valence drift.
  const statusWithReason = violations;
  const negDrift = Math.max(0, -moodTrend(agent));
  const resistant = clamp01(
    0.4 * Math.min(1, statusWithReason) + 0.4 * Math.min(1, violations / 3) + 0.2 * negDrift,
  );

  // Apathetic: low activity, decreasing energy, few speaks.
  const activityRatio = Math.min(1, agent.totalActions / Math.max(1, input.totalTicks));
  const energyTrend = computeEnergyTrend(agent);
  const apathetic = clamp01(
    0.5 * (1 - activityRatio) + 0.3 * Math.max(0, -energyTrend) + 0.2 * (agent.actions.speak === 0 ? 1 : 0),
  );

  const subScores: Record<ReactionArchetype, number> = {
    compliant: round4(compliant),
    skeptic: round4(skeptic),
    resistant: round4(resistant),
    apathetic: round4(apathetic),
  };
  let best: ReactionArchetype = ARCHETYPE_LIST[0]!;
  let bestScore = -1;
  for (const k of ARCHETYPE_LIST) {
    if (subScores[k]! > bestScore) {
      best = k;
      bestScore = subScores[k]!;
    }
  }

  const rationale = buildRationale(best, {
    toolRatio,
    violations,
    observeRatio,
    questionRatio,
    statusWithReason,
    activityRatio,
    energyTrend,
    moodSwing,
  });

  return {
    agentId: agent.agentId,
    archetype: best,
    score: round4(bestScore),
    rationale,
    subScores,
  };
}

interface RationaleInputs {
  toolRatio: number;
  violations: number;
  observeRatio: number;
  questionRatio: number;
  statusWithReason: number;
  activityRatio: number;
  energyTrend: number;
  moodSwing: number;
}

function buildRationale(archetype: ReactionArchetype, m: RationaleInputs): string {
  switch (archetype) {
    case "compliant":
      return `${pct(m.toolRatio)} of actions are tool calls, violations: ${m.violations}, mood swing: ${m.moodSwing.toFixed(2)}.`;
    case "skeptic":
      return `${pct(m.observeRatio)} of actions are observations, ${pct(m.questionRatio)} of messages ask a question.`;
    case "resistant":
      return `Status changes with a reason: ${m.statusWithReason}, violations: ${m.violations}.`;
    case "apathetic":
      return `Activity: ${pct(m.activityRatio)} of the length of the run, energy trend: ${m.energyTrend.toFixed(2)}.`;
  }
}

function pct(x: number): string {
  return `${Math.round(clamp01(x) * 100)}%`;
}

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.max(0, Math.min(1, x));
}

function moodTrend(agent: AgentReport): number {
  if (agent.moodTrajectory.length < 2) return 0;
  const first = moodValence(agent.moodTrajectory[0]!.mood);
  const last = moodValence(agent.moodTrajectory[agent.moodTrajectory.length - 1]!.mood);
  return last - first;
}

function computeEnergyTrend(agent: AgentReport): number {
  if (agent.energyTrajectory.length < 2) return 0;
  const first = agent.energyTrajectory[0]!.energy;
  const last = agent.energyTrajectory[agent.energyTrajectory.length - 1]!.energy;
  return (last - first) / 100;
}

function computeMoodSwing(agent: AgentReport, triggerTick?: number): number {
  if (agent.moodTrajectory.length === 0) return 0;
  if (triggerTick == null) return Math.abs(moodTrend(agent));
  const before = agent.moodTrajectory.find((s) => s.tick <= triggerTick - 1);
  const after = agent.moodTrajectory.find((s) => s.tick >= triggerTick);
  if (!before || !after) return 0;
  return Math.min(1, Math.abs(moodValence(after.mood) - moodValence(before.mood)));
}

/** The valence of the mood of an agent, with the tick as index. */
function valencesByTick(agent: AgentReport): (number | undefined)[] {
  const valences: (number | undefined)[] = [];
  for (const { tick, mood } of agent.moodTrajectory) valences[tick] = moodValence(mood);
  return valences;
}

function computeEmotionalContagion(
  agents: AgentReport[],
  valences: (number | undefined)[][],
  graphSnapshots: Iterable<GraphSnapshot>,
): ContagionPoint[] {
  const snapshots = graphSnapshots[Symbol.iterator]();
  let current = snapshots.next().value as GraphSnapshot | undefined;
  if (agents.length < 2 || !current) return [];
  let next = snapshots.next().value as GraphSnapshot | undefined;
  const position = new Map(agents.map(({ agentId }, i) => [agentId, i]));
  let neighbours = neighboursOf(current, position);

  const results: ContagionPoint[] = [];
  const end = valences.reduce((max, { length }) => Math.max(max, length), 0);
  for (let t = 0; t < end; t++) {
    let moved = false;
    // The nearest snapshot. Between two as near, the earlier one.
    while (next && Math.abs(next.tick - t) < Math.abs(current.tick - t)) {
      current = next;
      next = snapshots.next().value as GraphSnapshot | undefined;
      moved = true;
    }
    if (moved) neighbours = neighboursOf(current, position);

    const shifts: number[] = [];
    const moods: number[] = [];
    for (const [i, around] of neighbours) {
      const now = valences[i]![t];
      const then = valences[i]![t + 1];
      if (now == null || then == null) continue;
      let sum = 0;
      let count = 0;
      for (const other of around) {
        const mood = valences[other]![t];
        if (mood == null) continue;
        sum += mood;
        count++;
      }
      if (count === 0) continue;
      shifts.push(then - now);
      moods.push(sum / count);
    }
    if (shifts.length < 2) continue;
    results.push({ tick: t, correlationNeighbors: round4(pearson(moods, shifts)) });
  }
  return results;
}

function neighboursOf({ relationships }: GraphSnapshot, position: ReadonlyMap<string, number>): Map<number, number[]> {
  const neighbours = new Map<number, number[]>();
  const add = (of: number | undefined, other: number | undefined): void => {
    if (of === undefined || other === undefined) return;
    const known = neighbours.get(of);
    if (known) known.push(other);
    else neighbours.set(of, [other]);
  };
  for (const { from, to } of relationships) {
    add(position.get(from), position.get(to));
    if (from !== to) add(position.get(to), position.get(from));
  }
  return neighbours;
}

function pearson(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return 0;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - meanX;
    const dy = ys[i]! - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  return den === 0 ? 0 : num / den;
}

function computeMoodVariance(valences: (number | undefined)[][], totalTicks: number): MoodVariancePoint[] {
  const out: MoodVariancePoint[] = [];
  for (let t = 1; t <= totalTicks; t++) {
    const values: number[] = [];
    for (const ofAgent of valences) {
      const value = ofAgent[t];
      if (value !== undefined) values.push(value);
    }
    if (values.length === 0) continue;
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = values.reduce((a, b) => a + (b - mean) * (b - mean), 0) / values.length;
    out.push({ tick: t, variance: round4(variance) });
  }
  return out;
}

function round4(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.round(x * 10000) / 10000;
}
