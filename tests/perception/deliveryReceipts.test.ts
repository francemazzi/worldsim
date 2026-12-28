import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import { LocationIndex } from "../../src/location/LocationIndex.js";
import { PerceptionEngine } from "../../src/perception/PerceptionEngine.js";
import { createStimulusId, StimulusBus } from "../../src/perception/StimulusBus.js";
import { MultiWorldRegistry } from "../../src/studio/MultiWorldRegistry.js";
import { withRun } from "../../src/studio/withRun.js";
import { registerPerceptionApi } from "../../src/studio/api/perceptionApi.js";
import type { AgentMessage } from "../../src/types/AgentTypes.js";
import type { WorldSimPlugin } from "../../src/types/PluginTypes.js";
import type { Stimulus } from "../../src/types/StimulusTypes.js";

const HERE = { latitude: 45, longitude: 9 };
const FAR = { latitude: 46, longitude: 9 };

function speech(sourceId: string, tick = 1): Stimulus {
  return {
    id: createStimulusId(),
    kind: "speech",
    channel: "sound",
    source: { kind: "agent", id: sourceId },
    tick,
    intensity: 0.7,
    payload: "WORDS",
  };
}

describe("recorded reception", () => {
  function setup() {
    const locations = new LocationIndex();
    const engine = new PerceptionEngine({
      locationIndex: locations,
      defaultSenses: [{ channel: "sound", radiusKm: 0.05 }],
    });
    const bus = new StimulusBus(2);
    bus.setPublishListener((stim) => engine.recordReception(stim));
    bus.newTick(1);
    for (const id of ["speaker", "leaver", "arriver"]) engine.registerAgent(id);
    locations.update("speaker", HERE);
    locations.update("leaver", HERE);
    locations.update("arriver", FAR);
    return { locations, engine, bus };
  }
  const receivers = ({ engine, bus }: ReturnType<typeof setup>, tick = 1) =>
    [...engine.perceiveAll(bus, tick).keys()];

  it("does not change when speaker or listeners move", () => {
    const world = setup();
    world.bus.publish(speech("speaker"));
    world.locations.update("leaver", FAR);
    world.locations.update("arriver", HERE);
    expect(receivers(world)).toEqual(["leaver"]);
    world.locations.update("speaker", FAR);
    expect(receivers(world)).toEqual(["leaver"]);
    expect(world.engine.perceiveFor("leaver", world.bus, 1)[0]).toMatchObject({
      distanceKm: 0,
      perceivedIntensity: 0.7,
    });
  });

  it("ignores filters added and agents registered after the emission", () => {
    const world = setup();
    world.bus.publish(speech("speaker"));
    world.engine.addFilter(() => false);
    world.engine.registerAgent("late");
    world.locations.update("late", HERE);
    expect(receivers(world)).toEqual(["leaver"]);
  });

  it("is forgotten with the stimulus, and a returned percept cannot alter it", () => {
    const world = setup();
    world.bus.publish(speech("speaker"));
    world.engine.perceiveFor("leaver", world.bus, 1)[0]!.perceivedIntensity = 0;
    expect(world.engine.perceiveFor("leaver", world.bus, 1)[0]!.perceivedIntensity).toBe(0.7);
    world.bus.newTick(2);
    expect(receivers(world)).toEqual(["leaver"]);
    world.bus.newTick(3);
    expect(receivers(world)).toEqual([]);
  });
});

describe("reception in a running world", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  /** `speaker` talks in tick 1. Between the ticks the two listeners swap places. */
  async function run(plugin?: Partial<WorldSimPlugin>) {
    const prompts: { agent: string; tick: number; text: string }[] = [];
    const engine: WorldEngine = new WorldEngine({
      worldId: "receipts",
      maxTicks: 2,
      llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
      adapterFactory: ({ model }) => {
        const chat = async (messages: AgentMessage[]): Promise<LLMResponse> => {
          const tick = engine.getMessageBus().currentTick;
          prompts.push({ agent: model, tick, text: messages.map((m) => m.content).join("\n") });
          return {
            content: JSON.stringify(
              model === "speaker" && tick === 1
                ? { actionType: "speak", content: "WORDS" }
                : { actionType: "observe", content: "ok" },
            ),
          };
        };
        return { chat, chatWithTools: chat };
      },
      interaction: {
        mode: "perception",
        defaultSenses: [{ channel: "sound", radiusKm: 0.05 }, { channel: "language" }],
      },
    });
    if (plugin) engine.use({ name: "hook", version: "1.0.0", ...plugin });
    for (const [id, location] of [["speaker", HERE], ["leaver", HERE], ["arriver", FAR]] as const) {
      engine.addAgent({
        id,
        role: "person",
        name: id,
        llm: { model: id },
        // Tired and without goals: only something perceived gets them a turn.
        initialState: { energy: id === "speaker" ? 100 : 5 },
        profile: { name: id, personality: [], goals: [], location: { current: location } },
      });
    }
    const studio: Record<string, unknown> = {};
    engine.on("tick", (tick) => {
      if (tick !== 2) return;
      engine.updateAgentPosition("leaver", FAR.latitude, FAR.longitude);
      engine.updateAgentPosition("arriver", HERE.latitude, HERE.longitude);
      for (const id of ["leaver", "arriver"]) studio[id] = perceptsInStudio(engine, id, 1);
    });
    await engine.start();
    return {
      studio,
      activeInTick2: prompts.filter((p) => p.tick === 2).map((p) => p.agent).sort(),
      heardBy: prompts.filter((p) => p.text.includes("WORDS")).map((p) => p.agent),
    };
  }

  it("uses the same recipients for activation, idle check, prompt and Studio", async () => {
    const result = await run();
    expect(result.heardBy).toEqual(["leaver"]);
    expect(result.activeInTick2).toEqual(["leaver", "speaker"]);
    expect(result.studio).toEqual({ leaver: ["WORDS"], arriver: [] });
  });

  it("still lets a plugin remove a percept", async () => {
    const result = await run({ onPerceptDelivered: async () => [] });
    expect(result.heardBy).toEqual([]);
  });
});

function perceptsInStudio(engine: WorldEngine, agentId: string, tick: number): unknown[] {
  type Handler = (req: unknown, res: unknown, params: object, query: object) => Promise<void>;
  const routes = new Map<string, Handler>();
  const router = { get: (path: string, handler: Handler) => routes.set(path, handler) };
  const runs = new MultiWorldRegistry();
  runs.registerRun(engine);
  registerPerceptionApi(router as unknown as Parameters<typeof registerPerceptionApi>[0], withRun(runs));
  let body = "";
  const response = {
    writeHead: () => response,
    setHeader: () => response,
    end: (text: string) => {
      body = text;
    },
  };
  void routes.get("/api/perception/percepts/:agentId")!({}, response, { agentId }, { tick: String(tick) });
  return (JSON.parse(body) as { percepts: { payload: unknown }[] }).percepts.map((p) => p.payload);
}
