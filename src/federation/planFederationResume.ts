import { JournalReader } from "../journal/JournalReader.js";
import type { ReplayConfig } from "../types/ReplayTypes.js";
import type { CrossWorldEnvelope, FederationBoundary } from "./types.js";

export interface FederationResume {
  /** The `replay` option for each world, by `worldId`. */
  replay: Record<string, ReplayConfig>;
  /** The last complete tick of each world. */
  ticks: Record<string, number>;
  /** Messages that had been sent and not received. They arrive in the first new tick. */
  inTransit: CrossWorldEnvelope[];
}

interface RecordedWorld {
  from: string;
  runId: string;
  tick: number;
  sent: Map<string, CrossWorldEnvelope>;
  received: Map<string, { envelope: CrossWorldEnvelope; tick: number }>;
}

/**
 * Finds where the connected worlds whose runs are given can go on together. Each one goes on from its
 * last complete tick, and messages that were on their way are delivered. It only reads: when it
 * fails, no world has changed.
 */
export async function planFederationResume(runs: readonly string[], options: Pick<FederationBoundary, "waitMs"> = {}): Promise<FederationResume> {
  const worlds = new Map<string, RecordedWorld>();
  for (const [worldId, world] of await Promise.all(runs.map(readWorld))) {
    const other = worlds.get(worldId);
    if (other) throw new Error(`The runs in ${other.from} and ${world.from} are of the same world, "${worldId}".`);
    worlds.set(worldId, world);
  }
  if (worlds.size < 2) throw new Error("planFederationResume needs the runs of two worlds or more.");

  for (const [worldId, { received }] of worlds) {
    for (const [id, { envelope: { fromWorldId }, tick }] of received) {
      const sender = worlds.get(fromWorldId);
      if (!sender) throw new Error(`World "${worldId}" received a message from "${fromWorldId}" at tick ${tick}. The run of "${fromWorldId}" is needed too.`);
      if (!sender.sent.has(id)) {
        throw new Error(
          `World "${worldId}" received a message from "${fromWorldId}" at tick ${tick} that the run in ${sender.from} has not sent, up to its last complete tick ${sender.tick}. `
          + "These runs did not go on together, so they cannot resume together.",
        );
      }
    }
  }

  const inTransit = [...worlds.values()].flatMap(({ sent }) => [...sent.values()])
    .filter(({ fromWorldId, toWorldId, id }) => worlds.has(toWorldId) && !worlds.get(toWorldId)!.received.has(keyOf(fromWorldId, id)));
  const boundary = Object.fromEntries([...worlds].map(([worldId, { runId, tick }]) => [worldId, { runId, tick }]));
  return {
    replay: Object.fromEntries([...worlds].map(([worldId, { from, tick }]): [string, ReplayConfig] => [worldId, {
      from, untilTick: tick, then: "live",
      federation: { worlds: boundary, inTransit: inTransit.filter(({ toWorldId }) => toWorldId === worldId), ...options },
    }])),
    ticks: Object.fromEntries([...worlds].map(([worldId, { tick }]) => [worldId, tick])),
    inTransit,
  };
}

/** Up to the last complete tick. What came after is played again. */
async function readWorld(from: string): Promise<[string, RecordedWorld]> {
  const reader = await JournalReader.open(from);
  const { worldId, runId, content } = reader.manifest;
  if (content !== "full") throw new Error(`The run in ${from} was recorded without texts and values, so it cannot be resumed.`);
  const world: RecordedWorld = { from, runId, tick: -1, sent: new Map(), received: new Map() };
  let messages: Array<{ type: string; tick: number; envelope: CrossWorldEnvelope }> = [];
  const keep = (tick: number): void => {
    for (const { type, tick: at, envelope } of messages) {
      const key = keyOf(envelope.fromWorldId, envelope.id);
      if (type === "departure") world.sent.set(key, envelope);
      else world.received.set(key, { envelope, tick: at });
    }
    messages = [];
    world.tick = tick;
  };
  for await (const { type, tick, content: values } of reader.entries()) {
    if (type === "departure" || type === "arrival") messages.push({ type, tick, envelope: values!["envelope"] as CrossWorldEnvelope });
    else if (type === "tick:end") keep(tick);
    else if (type === "tick:start" && tick === 1) keep(0);
  }
  if (world.tick < 0) throw new Error(`The run in ${from} did not reach its first tick: there is nothing to resume.`);
  return [worldId, world];
}

function keyOf(fromWorldId: string, id: string): string {
  return `${fromWorldId}:${id}`;
}
