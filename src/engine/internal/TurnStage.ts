import { createHash } from "node:crypto";
import { asPart, boundToPart } from "../worldScope.js";
import { assertLimit } from "../../scheduling/assertLimit.js";
import type { SettledResult } from "../BatchExecutor.js";

export interface StagedAgent {
  id: string;
  /** Acts first when it is higher. Default: 0. */
  priority?: number | undefined;
}

interface Waiting {
  agent: StagedAgent;
  work: () => Promise<void>;
  resume: () => void;
}

/**
 * Runs the turns of a tick so that response times cannot change the outcome (ADR 006).
 *
 * Agents think at the same time and only read the world. Whoever wants to change it waits until
 * every other agent waits too, or has finished. Then the changes happen one at a time: higher
 * priority first, and a draw from the seed among equals. Then everybody goes on.
 */
export class TurnStage {
  private tick = 0;
  private round = 0;
  private free = 0;
  /** Agents that wait for a slot. */
  private ready: Array<() => void> = [];
  private agents = new Map<string, StagedAgent>();
  /** Agents in their turn that are not waiting. */
  private busy = 0;
  private waiting: Waiting[] = [];
  private acting: string | undefined;
  /** Changes so far. While it stays the same, the world does. */
  version = 0;

  constructor(
    private readonly limit: number = 100,
    private readonly seed: () => string = () => "worldsim",
    private readonly onRound?: ((round: number, agentIds: string[]) => void) | undefined,
  ) {
    assertLimit("maxConcurrentAgents", limit);
  }

  /** One turn for each agent. Results are in the order of `agents`, and a failure stops nobody else. */
  async run<A extends StagedAgent, T>(tick: number, agents: readonly A[], turn: (agent: A) => Promise<T>): Promise<SettledResult<T>[]> {
    this.tick = tick;
    this.round = 0;
    this.free = this.limit;
    this.agents = new Map(agents.map((agent) => [agent.id, agent]));
    this.busy = agents.length;
    try {
      return await Promise.all(agents.map(async (agent, index): Promise<SettledResult<T>> => {
        await this.takeSlot();
        try {
          return { status: "fulfilled", value: await asPart(agent.id, () => turn(agent)), index };
        } catch (error) {
          return { status: "rejected", error: error instanceof Error ? error : new Error(String(error)), index };
        } finally {
          this.agents.delete(agent.id);
          this.leave();
        }
      }));
    } finally {
      this.agents.clear();
    }
  }

  /** Runs what changes the world, when its turn comes. Outside a tick it runs at once. */
  async exclusive<T>(agentId: string, work: () => Promise<T>): Promise<T> {
    const agent = this.agents.get(agentId);
    if (!agent || this.acting === agentId) return work();

    let outcome: { value: T } | { error: unknown } | undefined;
    // Another agent starts the round, but what this one creates is its own.
    const own = boundToPart(work);
    await new Promise<void>((resume) => {
      this.waiting.push({
        agent,
        resume,
        work: async () => {
          try {
            outcome = { value: await own() };
          } catch (error) {
            outcome = { error };
          }
        },
      });
      this.leave();
    });
    if ("error" in outcome!) throw outcome.error;
    return outcome!.value;
  }

  private takeSlot(): Promise<void> {
    if (this.free > 0) {
      this.free--;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.ready.push(resolve));
  }

  /** The agent waits or has finished: its slot is for another one. */
  private leave(): void {
    this.busy--;
    const next = this.ready.shift();
    if (next) next();
    else this.free++;
    if (this.busy === 0 && this.waiting.length > 0) void this.changeTheWorld();
  }

  private async changeTheWorld(): Promise<void> {
    const round = ++this.round;
    const waiting = this.waiting.splice(0)
      .map((one) => ({ ...one, draw: this.drawFor(one.agent.id, round) }))
      .sort((a, b) => (b.agent.priority ?? 0) - (a.agent.priority ?? 0) || (a.draw < b.draw ? -1 : 1));
    this.onRound?.(round, waiting.map(({ agent }) => agent.id));
    for (const { agent, work } of waiting) {
      this.acting = agent.id;
      await work();
      this.version++;
    }
    this.acting = undefined;
    this.busy = waiting.length;
    for (const { resume } of waiting) void this.takeSlot().then(resume);
  }

  private drawFor(agentId: string, round: number): string {
    return createHash("sha256").update(JSON.stringify([this.seed(), this.tick, round, agentId])).digest("hex");
  }
}
