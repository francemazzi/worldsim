import { io, type Socket } from "socket.io-client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { NumberedEvent, WorldSnapshot, WorldUpdate } from "../../src/streaming/types.js";
import { StudioServer } from "../../src/studio/StudioServer.js";
import type { WorldEvent } from "../../src/types/WorldTypes.js";

/** An engine that logs what it is told. Like the real one, it keeps only the last events. */
function fakeEngine(keep = 10_000) {
  const handlers: Record<string, ((value: any) => void)[]> = { event: [], tick: [] };
  let log: WorldEvent[] = [];
  let tick = 0;
  const statuses: Record<string, string> = { ada: "running", bob: "running" };
  const engine = {
    on: (event: string, handler: (value: any) => void) => { handlers[event]!.push(handler); },
    getRunId: () => "run-1",
    getContext: () => ({ worldId: "w", tickCount: tick }),
    getEventLog: () => log,
    getAgentStatuses: () => ({ ...statuses }),
    getAgent: () => undefined,
    getStatus: () => "running",
  } as unknown as WorldEngine;
  return {
    engine,
    statuses,
    tick: () => { tick++; for (const handler of handlers["tick"]!) handler(tick); },
    log: (type: string, agentId = "ada", metadata = {}) => {
      const event = { type, tick, agentId, payload: null, timestamp: new Date(), metadata } as unknown as WorldEvent;
      log = [...log, event].slice(-keep);
      for (const handler of handlers["event"]!) handler(event);
    },
  };
}

let studio: StudioServer;
const clients: Socket[] = [];

async function connect(world: ReturnType<typeof fakeEngine>) {
  studio = new StudioServer({ port: 0, engine: world.engine });
  await studio.start();
  const client = io(`http://127.0.0.1:${studio.getPort()}`, { transports: ["websocket"], reconnectionDelay: 10 });
  clients.push(client);
  const updates: WorldUpdate[] = [];
  const snapshots: WorldSnapshot[] = [];
  let messages = 0;
  client.onAny(() => { messages++; });
  client.on("world:update", (update) => updates.push(update));
  client.on("world:snapshot", (snapshot) => snapshots.push(snapshot));
  await vi.waitFor(() => expect(snapshots).toHaveLength(1));
  return { client, updates, snapshots, messages: () => messages };
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await studio.close();
});

const seqs = (events: readonly WorldEvent[]) => (events as NumberedEvent[]).map(({ seq }) => seq);
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

describe("live updates of Studio", () => {
  it("sends 1,000 events of one frame as one message, in order and without loss", async () => {
    const world = fakeEngine();
    const { updates, messages } = await connect(world);
    world.tick();
    for (let i = 0; i < 1000; i++) world.log(`event-${i}`);
    await vi.waitFor(() => expect(updates).toHaveLength(1));
    await new Promise((resolve) => { setTimeout(resolve, 250); });

    expect(messages()).toBe(2);
    expect(updates[0]).toMatchObject({ worldId: "w", tick: 1, eventCount: 1000, activeAgents: 2, totalAgents: 2 });
    expect(updates[0]!.events.map(({ type }) => type)).toEqual(range(0, 1000).map((i) => `event-${i}`));
    expect(seqs(updates[0]!.events)).toEqual(range(0, 1000));
  });

  it("goes on in the next frame, and sends nothing when nothing happens", async () => {
    const world = fakeEngine();
    const { updates } = await connect(world);
    world.log("first");
    await vi.waitFor(() => expect(updates).toHaveLength(1));
    world.log("second");
    await vi.waitFor(() => expect(updates).toHaveLength(2));
    await new Promise((resolve) => { setTimeout(resolve, 250); });
    expect(updates.map(({ events }) => seqs(events))).toEqual([[0], [1]]);
  });

  it("carries the new status of the agents that were paused, and not the messages each one read", async () => {
    const world = fakeEngine();
    const { updates } = await connect(world);
    world.statuses["bob"] = "paused";
    world.log("agent:paused", "bob");
    world.log("action:executed", "ada", { tickSequence: 1, observedMessageIds: ["m1", "m2"] });
    await vi.waitFor(() => expect(updates).toHaveLength(1));
    expect(updates[0]!.statuses).toEqual({ bob: "paused" });
    expect(updates[0]!.events[1]!.metadata).toEqual({ tickSequence: 1 });
    const { events } = await fetch(`http://127.0.0.1:${studio.getPort()}/api/events?agent=ada`).then((r) => r.json()) as any;
    expect(events[0].metadata.observedMessageIds).toEqual(["m1", "m2"]);
  });

  it("gives a client that returns everything it missed", async () => {
    const world = fakeEngine(150);
    const { client, updates, snapshots } = await connect(world);
    for (let i = 0; i < 5; i++) world.log("before");
    await vi.waitFor(() => expect(updates).toHaveLength(1));

    client.disconnect();
    for (let i = 0; i < 300; i++) world.log("missed");
    world.statuses["bob"] = "stopped";
    await new Promise((resolve) => { setTimeout(resolve, 150); });
    client.connect();
    await vi.waitFor(() => expect(snapshots).toHaveLength(2));
    world.log("after");
    await vi.waitFor(() => expect(updates).toHaveLength(2));

    expect(snapshots[1]).toMatchObject({ eventCount: 305, runId: updates[0]!.runId });
    expect(snapshots[1]!.agents.map(({ status }) => status)).toEqual(["running", "stopped"]);
    expect([...seqs(snapshots[1]!.recentEvents), ...seqs(updates[1]!.events)]).toEqual(range(205, 306));

    // Older ones are read by number, however many have come in since.
    const page = (before: number) => fetch(`http://127.0.0.1:${studio.getPort()}/api/events?before=${before}&limit=30`)
      .then((r) => r.json()) as Promise<{ events: NumberedEvent[]; total: number }>;
    const older = await page(205);
    expect(seqs(older.events).sort((a, b) => a - b)).toEqual(range(175, 205));
    // The log keeps 150 events: 156 is the first of them.
    expect((await page(175)).total).toBe(19);
  });
});
