import type {
  AgentReport,
  PolicyShockAnalysis,
  ShockDeltas,
  ShockWindowStats,
  TickTotals,
} from "../types/ReportTypes.js";

export interface ShockAnalyzerInput {
  /** Tick at which the policy was triggered. */
  triggerTick: number;
  /** Optional human-readable description of the policy. */
  description?: string | undefined;
  /** Pre/post window size in ticks (default 5). */
  windowTicks?: number;
  /** Totals of each tick, for the rates. A tick without totals counts as empty. */
  byTick: readonly TickTotals[];
  /** Per-agent report (used to derive mood/energy per tick). */
  agents: AgentReport[];
  /** Total number of ticks in the simulation. */
  totalTicks: number;
}

const DEFAULT_WINDOW = 5;
const RECOVERY_TOLERANCE = 0.1;

/** Null when the trigger is after the last tick: nothing has been measured since. */
export function analyzeShock(input: ShockAnalyzerInput): PolicyShockAnalysis | null {
  const w = input.windowTicks ?? DEFAULT_WINDOW;
  const preStart = Math.max(1, input.triggerTick - w);
  const preEnd = input.triggerTick - 1;
  const postStart = Math.max(1, input.triggerTick);
  const postEnd = Math.min(input.totalTicks, input.triggerTick + w - 1);

  if (postEnd < postStart) return null;

  const pre = preEnd >= preStart ? aggregateWindow(preStart, preEnd, input) : null;
  const post = aggregateWindow(postStart, postEnd, input);

  const deltas: ShockDeltas | null = pre && {
    avgEnergy: round4(post.avgEnergy - pre.avgEnergy),
    speakRate: round4(post.speakRate - pre.speakRate),
    violationRate: round4(post.violationRate - pre.violationRate),
    toolCallRate: round4(post.toolCallRate - pre.toolCallRate),
    moodChanged: post.avgMood !== pre.avgMood,
  };

  const recoveryTicks = pre && computeRecoveryTicks(
    input.agents,
    input.triggerTick,
    w,
    pre.avgEnergy,
    input.totalTicks,
  );

  const result: PolicyShockAnalysis = {
    triggerTick: input.triggerTick,
    windowTicks: w,
    pre,
    post,
    deltas,
    recoveryTicks,
  };
  if (input.description) result.description = input.description;
  return result;
}

function aggregateWindow(
  start: number,
  end: number,
  input: ShockAnalyzerInput,
): ShockWindowStats {
  const span = end - start + 1;
  const ticks = input.byTick.filter(({ tick }) => tick >= start && tick <= end);
  const sum = (key: "speaks" | "toolCalls" | "violations"): number => ticks.reduce((total, t) => total + t[key], 0);

  const agentCount = Math.max(1, input.agents.filter((a) => a.role !== "control").length);
  const energies: number[] = [];
  const moodCounts = new Map<string, number>();
  for (const a of input.agents) {
    if (a.role === "control") continue;
    for (const snap of a.energyTrajectory) {
      if (snap.tick >= start && snap.tick <= end) energies.push(snap.energy);
    }
    for (const snap of a.moodTrajectory) {
      if (snap.tick >= start && snap.tick <= end) {
        moodCounts.set(snap.mood, (moodCounts.get(snap.mood) ?? 0) + 1);
      }
    }
  }
  const avgEnergy = energies.length
    ? energies.reduce((a, b) => a + b, 0) / energies.length
    : 0;
  let topMood = "neutral";
  let topCount = 0;
  for (const [m, c] of moodCounts) {
    if (c > topCount) {
      topMood = m;
      topCount = c;
    }
  }

  return {
    avgMood: topMood,
    avgEnergy: round2(avgEnergy),
    speakRate: round4(sum("speaks") / span / agentCount),
    violationRate: round4(sum("violations") / span),
    toolCallRate: round4(sum("toolCalls") / span / agentCount),
  };
}

function computeRecoveryTicks(
  agents: AgentReport[],
  triggerTick: number,
  windowTicks: number,
  preEnergy: number,
  totalTicks: number,
): number | null {
  if (preEnergy === 0) return null;
  const tolerance = preEnergy * RECOVERY_TOLERANCE;
  const firstAfter = triggerTick + windowTicks;
  const byTick = new Map<number, { total: number; count: number }>();
  for (const agent of agents) {
    if (agent.role === "control") continue;
    for (const { tick, energy } of agent.energyTrajectory) {
      const sum = byTick.get(tick);
      if (sum) {
        sum.total += energy;
        sum.count++;
      } else if (tick >= firstAfter) {
        byTick.set(tick, { total: energy, count: 1 });
      }
    }
  }
  for (let t = firstAfter; t <= totalTicks; t++) {
    const sum = byTick.get(t);
    if (sum && Math.abs(sum.total / sum.count - preEnergy) <= tolerance) return t - triggerTick;
  }
  return null;
}

function round2(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.round(x * 100) / 100;
}

function round4(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.round(x * 10000) / 10000;
}
