import { bench, describe } from "vitest";
import { avg, createBenchEngine, formatMs, formatMB, measureOfflineRun } from "./helpers.js";
import { MessageRouter } from "../src/agents/internal/MessageRouter.js";
import { MessageBus } from "../src/messaging/MessageBus.js";
import { runAgentTurn } from "../src/graph/AgentGraph.js";
import { LocationIndex } from "../src/location/LocationIndex.js";
import { PerceptionEngine } from "../src/perception/PerceptionEngine.js";
import { StimulusBus } from "../src/perception/StimulusBus.js";
import { InMemoryGraphStore } from "../src/stores/InMemoryGraphStore.js";
import type { Stimulus } from "../src/types/StimulusTypes.js";

describe("WorldSim Synthetic Benchmark", () => {
  bench(
    "100 agents, unlimited concurrency, 3 ticks",
    async () => {
      const { engine } = createBenchEngine({
        agents: 100,
        ticks: 3,
        maxConcurrent: undefined,
      });
      await measureOfflineRun(engine);
    },
    { iterations: 3, warmupIterations: 1 },
  );

  bench(
    "100 agents, capped 20 concurrency, 3 ticks",
    async () => {
      const { engine } = createBenchEngine({
        agents: 100,
        ticks: 3,
        maxConcurrent: 20,
      });
      await measureOfflineRun(engine);
    },
    { iterations: 3, warmupIterations: 1 },
  );

  bench(
    "100 agents, capped 20, neighborhood, 3 ticks",
    async () => {
      const { engine } = createBenchEngine({
        agents: 100,
        ticks: 3,
        maxConcurrent: 20,
        neighborhood: true,
      });
      await measureOfflineRun(engine);
    },
    { iterations: 3, warmupIterations: 1 },
  );

  bench(
    "500 agents, capped 50, neighborhood + schedule, 3 ticks",
    async () => {
      const { engine } = createBenchEngine({
        agents: 500,
        ticks: 3,
        maxConcurrent: 50,
        neighborhood: true,
        schedule: true,
      });
      await measureOfflineRun(engine);
    },
    { iterations: 2, warmupIterations: 1 },
  );

  bench(
    "1000 agents, capped 50, neighborhood + schedule, 3 ticks",
    async () => {
      const { engine } = createBenchEngine({
        agents: 1000,
        ticks: 3,
        maxConcurrent: 50,
        neighborhood: true,
        schedule: true,
      });
      await measureOfflineRun(engine);
    },
    { iterations: 2, warmupIterations: 1 },
  );
});

function createPerceptionBench(agentCount: number): {
  engine: PerceptionEngine;
  bus: StimulusBus;
} {
  const idx = new LocationIndex();
  const engine = new PerceptionEngine({ locationIndex: idx });
  const bus = new StimulusBus();
  bus.newTick(1);

  for (let i = 0; i < agentCount; i++) {
    const id = `agent-${i}`;
    idx.update(id, {
      latitude: 45 + (i % 20) * 0.00005,
      longitude: 9 + Math.floor(i / 20) * 0.00005,
    });
    engine.registerAgent(id, [{ channel: "sound", radiusKm: 0.2 }]);
  }

  for (let i = 0; i < agentCount; i++) {
    const stim: Stimulus = {
      id: `bench-stim-${agentCount}-${i}`,
      kind: "speech",
      channel: "sound",
      source: { kind: "agent", id: `agent-${i}` },
      tick: 1,
      intensity: 0.8,
      payload: { text: "benchmark" },
    };
    bus.publish(stim);
  }

  return { engine, bus };
}

describe("PerceptionEngine Micro Benchmark", () => {
  const perception100 = createPerceptionBench(100);
  const perception500 = createPerceptionBench(500);

  bench(
    "perceiveAll: 100 agents / 100 stimuli",
    () => {
      perception100.engine.perceiveAll(perception100.bus, 1);
    },
    { iterations: 20, warmupIterations: 5 },
  );

  bench(
    "perceiveFor: 100 agents / 100 stimuli",
    () => {
      for (let i = 0; i < 100; i++) {
        perception100.engine.perceiveFor(`agent-${i}`, perception100.bus, 1);
      }
    },
    { iterations: 20, warmupIterations: 5 },
  );

  bench(
    "perceiveAll: 500 agents / 500 stimuli",
    () => {
      perception500.engine.perceiveAll(perception500.bus, 1);
    },
    { iterations: 10, warmupIterations: 2 },
  );

  bench(
    "perceiveFor: 500 agents / 500 stimuli",
    () => {
      for (let i = 0; i < 500; i++) {
        perception500.engine.perceiveFor(`agent-${i}`, perception500.bus, 1);
      }
    },
    { iterations: 10, warmupIterations: 2 },
  );
});

// Detailed stats benchmark — runs once, prints metrics
describe("Detailed Stats", () => {
  bench(
    "1000 agents detailed",
    async () => {
      const rssBefore = process.memoryUsage().rss;
      const { engine, llm } = createBenchEngine({
        agents: 1000,
        ticks: 3,
        maxConcurrent: 50,
        neighborhood: true,
        schedule: true,
      });

      const { tickTimesMs } = await measureOfflineRun(engine);

      const rssAfter = process.memoryUsage().rss;
      const events = engine.getEventLog();
      const actions = events.filter((e) => e.type === "action:executed");

      console.log("\n┌─── 1000 Agents Detailed Stats ───┐");
      console.log(`│ LLM calls:      ${llm.callCount}`);
      console.log(`│ Max concurrent:  ${llm.maxConcurrent}`);
      console.log(`│ Actions/tick:    ${Math.round(actions.length / 3)}`);
      console.log(`│ Tick avg:        ${formatMs(avg(tickTimesMs))}`);
      console.log(`│ RSS delta:       +${formatMB(rssAfter - rssBefore)}`);
      console.log("└──────────────────────────────────┘\n");
    },
    { iterations: 1, warmupIterations: 0 },
  );
});

describe("Publishing 100 utterances", () => {
  for (const listeners of [100, 500]) {
    bench(`to ${listeners} listeners`, () => publishUtterances(listeners, 100), { iterations: 10, warmupIterations: 3 });
  }
});

/** The router alone, with no model: every listener hears every utterance. */
async function publishUtterances(listeners: number, utterances: number): Promise<void> {
  const perceptionEngine = new PerceptionEngine({ defaultSenses: [{ channel: "sound" }] });
  for (let i = 0; i < listeners; i++) perceptionEngine.registerAgent(`agent-${i}`);
  const stimulusBus = new StimulusBus();
  stimulusBus.setPublishListener((stim) => perceptionEngine.recordReception(stim));
  stimulusBus.newTick(1);
  const bus = new MessageBus();
  bus.newTick(1);
  const router = new MessageRouter(bus, { stimulusBus, perceptionEngine });
  for (let i = 0; i < utterances; i++) {
    await router.publish("speaker", { agentId: "speaker", actionType: "speak", payload: "hello", tick: 1 }, 1, false);
  }
}

describe("Who hears 200 sounds among 1,000 agents who hear at 50 m", () => {
  for (const [name, sideKm] of [["sparse, 5 km wide", 5], ["medium, 500 m wide", 0.5], ["dense, 50 m wide", 0.05]] as const) {
    const world = createSquare(1000, sideKm);
    bench(name, () => world.publish(200), { iterations: 20, warmupIterations: 5 });
    bench(`${name}: move everyone`, () => world.moveAll(), { iterations: 20, warmupIterations: 5 });
  }
});

function createSquare(agents: number, sideKm: number): { publish: (sounds: number) => void; moveAll: () => void } {
  let seed = 7;
  const next = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const locationIndex = new LocationIndex();
  const engine = new PerceptionEngine({ locationIndex, defaultSenses: [{ channel: "sound", radiusKm: 0.05 }] });
  const moveAll = (): void => {
    for (let i = 0; i < agents; i++) {
      locationIndex.update(`agent-${i}`, {
        latitude: 45 + (next() * sideKm) / 111,
        longitude: 9 + (next() * sideKm) / 78,
      });
    }
  };
  moveAll();
  for (let i = 0; i < agents; i++) engine.registerAgent(`agent-${i}`);
  locationIndex.setCellSize(engine.suggestCellSizeKm()!);
  const publish = (sounds: number): void => {
    for (let i = 0; i < sounds; i++) {
      engine.recordReception({
        id: `sound-${i}`, kind: "sound", channel: "sound", source: { kind: "agent", id: `agent-${i}` },
        tick: 1, intensity: 0.7, payload: "",
      });
    }
  };
  return { publish, moveAll };
}

describe("One turn of an agent, without the model", () => {
  const answer = async () => ({ content: "{}" });
  const worldContext = { worldId: "w", tickCount: 1, startedAt: new Date(0), metadata: {} };
  for (const count of [0, 5, 15]) {
    const tools = Array.from({ length: count }, (_, i) => ({
      name: `tool-${i}`, description: "", inputSchema: {}, execute: async () => "",
    }));
    bench(`${count} tools`, async () => {
      await runAgentTurn({
        llm: { chat: answer, chatWithTools: answer }, tools, maxIterations: 3, worldContext, messages: [],
      });
    });
  }
});

describe("Relationship lookup", async () => {
  const store = new InMemoryGraphStore();
  for (let i = 0; i < 50_000; i++) {
    await store.addRelationship({
      from: `agent-${i % 1000}`,
      to: `agent-${(i % 1000 + 1 + Math.floor(i / 1000)) % 1000}`,
      type: "knows",
      strength: (i * 7919 % 1000) / 1000,
      since: 0,
    });
  }

  bench("10 strongest contacts of 100 agents, 1,000 agents and 50,000 relationships", async () => {
    for (let i = 0; i < 100; i++) await store.getRelationships({ agentId: `agent-${i}`, limit: 10 });
  });
});
