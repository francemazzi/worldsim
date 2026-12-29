import { afterEach, describe, expect, it } from "vitest";
import { WorldEngine } from "../../src/index.js";
import { ChangeHistory, type Changes } from "../../src/studio/ChangeHistory.js";
import { StudioServer } from "../../src/studio/StudioServer.js";

let server: StudioServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

/** Ada worries from tick 3, Bruno gets a little more tired at each tick, Carla stays as she is. */
function village(interventions: { id: string; atTick: number }[] = [], maxTicks = 4): WorldEngine {
  const engine = new WorldEngine({
    worldId: "village", maxTicks, initiativeInterval: 1,
    llm: { baseURL: "http://unused.test", apiKey: "unused", model: "mock" },
  });
  const add = (id: string, stateUpdate: (tick: number) => object): void => {
    engine.addAgent({
      id, role: "person", name: id, iterationsPerTick: 1, profile: { name: id.toUpperCase(), personality: [], goals: [] },
      policy: ({ tick }) => ({ actionType: "observe", content: "", stateUpdate: stateUpdate(tick) }),
    });
  };
  add("ada", (tick) => ({ mood: tick >= 3 ? "worried" : "calm", energy: 50 }));
  add("bruno", (tick) => ({ mood: "calm", energy: 90 - tick }));
  add("carla", () => ({ mood: "calm", energy: 70 }));
  for (const one of interventions) engine.intervene({ ...one, publicEvent: { text: `News of ${one.id}` } });
  return engine;
}
const short = ({ agents }: Changes) => agents.map(({ id, before, now }) => `${id}: ${before.mood} ${before.energy}, ${now.mood} ${now.energy}`);

describe("who changed", () => {
  it("compares with how everyone was before they could react to the last intervention", async () => {
    const engine = village([{ id: "tax", atTick: 2 }, { id: "drought", atTick: 3 }, { id: "fire", atTick: 3 }]);
    const history = new ChangeHistory(engine);
    await engine.start();

    const last = history.since()!;
    expect(last.moments.map(({ id, tick, interventions }) => [id, tick, interventions.map((one) => one.interventionId)])).toEqual([
      ["start", 1, []], ["2", 2, ["tax"]], ["3", 3, ["drought", "fire"]],
    ]);
    expect(last.since).toBe("3");
    expect(short(last)).toEqual(["ada: calm 50, worried 50", "bruno: calm 88, calm 86"]);
    expect(last).toMatchObject({ changed: 2, moods: 1, total: 3 });
    expect(last.agents[0]!.name).toBe("ADA");
    expect(short(history.since("2")!)).toEqual(["ada: calm 50, worried 50", "bruno: calm 89, calm 86"]);
    expect(history.since("7")).toBeUndefined();
  });

  it("compares with the start when there was no intervention, and says when it saw nothing", async () => {
    const engine = village();
    const history = new ChangeHistory(engine);
    expect(history.since()).toMatchObject({ moments: [], since: null, agents: [], changed: 0 });
    await engine.start();
    expect(history.since()).toMatchObject({ since: "start", changed: 3, moods: 3, total: 3 });
  });

  it("keeps the last interventions only, and the start", async () => {
    const engine = village(Array.from({ length: 25 }, (_, i) => ({ id: `i${i + 1}`, atTick: i + 1 })), 25);
    const history = new ChangeHistory(engine);
    await engine.start();
    const ids = history.since()!.moments.map(({ id }) => id);
    expect(ids).toHaveLength(21);
    expect([ids[0], ids[1], ids.at(-1)]).toEqual(["start", "6", "25"]);
  });

  it("answers for the run that is asked for", async () => {
    const engine = village([{ id: "tax", atTick: 3 }]);
    server = new StudioServer({ engine, port: 0 });
    await server.start();
    await engine.start();
    const ask = async (query: string) => {
      const response = await fetch(`http://127.0.0.1:${server!.getPort()}/api/changes${query}`);
      return { status: response.status, body: (await response.json()) as Changes & { error?: string } };
    };
    const { status, body } = await ask(`?runId=${engine.getRunId()}`);
    expect([status, body.since, short(body)]).toEqual([200, "3", ["ada: calm 50, worried 50", "bruno: calm 88, calm 86"]]);
    expect((await ask("?worldId=village&since=start")).body.since).toBe("start");
    expect((await ask("?since=9")).status).toBe(404);
    expect((await ask("?runId=gone")).status).toBe(404);
  });
});
