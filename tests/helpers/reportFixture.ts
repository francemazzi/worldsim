import { RunTotals } from "../../src/analysis/RunTotals.js";
import type { AgentAction } from "../../src/types/AgentTypes.js";
import type { Conversation } from "../../src/types/ConversationTypes.js";
import type { Relationship } from "../../src/types/GraphTypes.js";
import type { AgentReport } from "../../src/types/ReportTypes.js";

const MOODS = ["sereno", "ansioso", "arrabbiato", "neutral", "felice", "triste"];
const TYPES = ["speak", "observe", "tool_call", "interact", "perceive"] as const;

/** A made-up run, the same at every call. */
export function reportFixture({ agents: size = 12, ticks = 40 } = {}) {
  let state = 5;
  const random = (): number => (state = (state * 48271) % 2147483647) / 2147483647;
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const agentIds = Array.from({ length: size }, (_, i) => `agent-${i}`);

  const actions: AgentAction[] = [];
  const agents: AgentReport[] = agentIds.map((agentId, i) => {
    const trajectory = Array.from({ length: ticks }, (_, t) => ({
      tick: t + 1, mood: pick(MOODS), energy: Math.round(random() * 100),
    }));
    return {
      agentId, name: agentId, role: i === size - 1 ? "control" : "person", personality: [pick(["curious", "shy"])],
      actions: { speak: 0, observe: 0, interact: 0, tool_call: 0, finish: 0, perceive: 0 },
      totalActions: 0, moodTrajectory: trajectory, energyTrajectory: trajectory,
      statusChanges: random() < 0.2 ? [{ tick: 3, from: "running", to: "paused", reason: "rest" }] : [],
    };
  });
  for (let tick = 1; tick <= ticks; tick++) {
    for (const [i, agent] of agents.entries()) {
      if (random() < 0.3) continue;
      const actionType = pick(TYPES);
      const target = random() < 0.6 ? pick(agentIds) : undefined;
      actions.push({
        agentId: agent.agentId, tick, actionType,
        payload: { content: `message ${tick} of ${i}${random() < 0.3 ? "?" : ""}`, ...(target ? { target } : {}) },
        ...(random() < 0.5 ? { metadata: { tickSequence: i, simulatedAtOffsetMs: Math.floor(random() * 100) } } : {}),
      });
      agent.actions[actionType]++;
      agent.totalActions++;
    }
  }

  const conversations: Conversation[] = [
    { id: "c1", participantIds: [agentIds[0]!, agentIds[1]!], initiatorId: agentIds[0]!, startTick: 2, turnNumber: 4 },
    { id: "c2", participantIds: agentIds.slice(2, 5), initiatorId: agentIds[2]!, startTick: 10, turnNumber: 7 },
  ] as Conversation[];

  const graph = new Map<string, Relationship>();
  const snapshots: { tick: number; relationships: Relationship[] }[] = [];
  for (let tick = 0; tick <= ticks; tick += 5) {
    for (let i = 0; i < size; i++) {
      const [from, to] = [pick(agentIds), pick(agentIds)];
      if (from === to) continue;
      const key = `${from}|${to}`;
      if (graph.has(key) && random() < 0.3) graph.delete(key);
      else graph.set(key, { from, to, type: "knows", strength: Math.round(random() * 100) / 100, since: tick, lastInteraction: tick });
    }
    snapshots.push({ tick, relationships: [...graph.values()].map((relationship) => ({ ...relationship })) });
  }
  const violationsByTick = new Map([[4, 1], [22, 3], [23, 1]]);
  return { agentIds, agents, actions, conversations, snapshots, violationsByTick, ticks };
}

/** The totals the report plugin would have after these actions. */
export function totalsOf(actions: AgentAction[], violationsByTick: Map<number, number> = new Map()): RunTotals {
  const totals = new RunTotals();
  for (const action of actions) totals.countAction(action);
  for (const [tick, count] of violationsByTick) for (let i = 0; i < count; i++) totals.countViolation(tick);
  return totals;
}
