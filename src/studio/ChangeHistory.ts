import type { WorldEngine } from "../engine/WorldEngine.js";
import type { InterventionRecord } from "../types/InterventionTypes.js";

/** Interventions to compare with. The state of every agent is kept for each. */
const MAX_INTERVENTIONS = 20;
/** Changed agents in one answer. The others are only counted. */
const MAX_AGENTS = 200;

interface Condition {
  mood: string;
  energy: number;
}

/** A moment to compare with: how everyone was before they could react to it. */
interface Moment {
  /** `start`, or the tick of the interventions. */
  id: string;
  tick: number;
  interventions: InterventionRecord[];
  conditions: Map<string, Condition>;
}

export interface AgentChange {
  id: string;
  name: string;
  before: Condition;
  now: Condition;
}

export interface Changes {
  moments: Omit<Moment, "conditions">[];
  /** The one that `agents` are compared with. Null when Studio has not seen any tick of the run. */
  since: string | null;
  /** The person agents that changed, those with another mood first, then by how much energy they gained or lost. */
  agents: AgentChange[];
  /** All that changed, also those left out of `agents`. */
  changed: number;
  /** Those with another mood. */
  moods: number;
  total: number;
}

/**
 * Remembers how the agents were at the start and before each intervention, to tell who has changed since.
 * It says what came after an intervention, not what it caused.
 */
export class ChangeHistory {
  private start: Moment | undefined;
  private readonly interventions: Moment[] = [];

  constructor(private readonly engine: WorldEngine) {
    engine.on("tick", (tick) => {
      this.start ??= this.remember("start", tick);
    });
    // Logged before any agent acts in its tick.
    engine.on("event", ({ type, tick, payload }) => {
      if (type !== "intervention:applied") return;
      let moment = this.interventions.at(-1);
      if (moment?.tick !== tick) {
        moment = this.remember(String(tick), tick);
        this.interventions.push(moment);
        if (this.interventions.length > MAX_INTERVENTIONS) this.interventions.shift();
      }
      moment.interventions.push(payload as InterventionRecord);
    });
  }

  /** Compares with the last intervention, or with the start, unless told otherwise. Undefined for an unknown moment. */
  since(id?: string): Changes | undefined {
    const all = [...(this.start ? [this.start] : []), ...this.interventions];
    const moment = id === undefined ? all.at(-1) : all.find((one) => one.id === id);
    if (id !== undefined && !moment) return undefined;
    const now = this.conditions();
    const agents: AgentChange[] = [];
    for (const [agentId, before] of moment?.conditions ?? []) {
      const current = now.get(agentId);
      if (!current || (current.mood === before.mood && current.energy === before.energy)) continue;
      agents.push({ id: agentId, name: this.engine.getAgent(agentId)?.getProfile()?.name ?? agentId, before, now: current });
    }
    const hasOtherMood = ({ before, now: { mood } }: AgentChange): boolean => mood !== before.mood;
    const energy = ({ before, now: { energy: left } }: AgentChange): number => Math.abs(left - before.energy);
    agents.sort((a, b) => Number(hasOtherMood(b)) - Number(hasOtherMood(a)) || energy(b) - energy(a) || a.id.localeCompare(b.id));
    return {
      moments: all.map(({ conditions: _conditions, ...rest }) => rest),
      since: moment?.id ?? null,
      agents: agents.slice(0, MAX_AGENTS),
      changed: agents.length,
      moods: agents.filter(hasOtherMood).length,
      total: now.size,
    };
  }

  private remember(id: string, tick: number): Moment {
    return { id, tick, interventions: [], conditions: this.conditions() };
  }

  private conditions(): Map<string, Condition> {
    const found = new Map<string, Condition>();
    for (const id of Object.keys(this.engine.getAgentStatuses())) {
      const agent = this.engine.getAgent(id);
      if (!agent || agent.role === "control") continue;
      const { mood, energy } = agent.getInternalState();
      found.set(id, { mood, energy });
    }
    return found;
  }
}
