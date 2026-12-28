import { describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import { reportGeneratorPlugin } from "../../src/plugins/built-in/ReportGeneratorPlugin.js";
import type { AgentTool } from "../../src/types/PluginTypes.js";
import type { SimulationReport } from "../../src/types/ReportTypes.js";
import type { LLMConfig, WorldConfig } from "../../src/types/WorldTypes.js";

type Answer = Record<string, unknown> | { tool: string };
/** What an agent answers at each tick. `heard` gives the id of the last message of another agent. */
type Script = (tick: number, heard: (id: string) => string | undefined) => Answer;

interface Setup {
  scripts: Record<string, Script>;
  config?: Partial<WorldConfig>;
  tools?: AgentTool[];
  shockAt?: number;
  before?: (engine: WorldEngine) => void;
}

async function run({ scripts, config, tools, shockAt, before }: Setup): Promise<SimulationReport> {
  const said = new Map<string, string>();
  const heard = (id: string): string | undefined => {
    for (const tick of engine.getStimulusBus().getRetainedTicks()) {
      for (const stimulus of engine.getStimulusBus().getBySource(id, tick)) said.set(id, stimulus.id);
    }
    return said.get(id);
  };
  const engine: WorldEngine = new WorldEngine({
    maxTicks: 3,
    interaction: { mode: "perception", defaultSenses: [{ channel: "sound" }] },
    llm: { baseURL: "http://unused", apiKey: "test", model: "default" },
    adapterFactory: ({ model }: LLMConfig) => {
      let usedTool = 0;
      const chat = async (): Promise<LLMResponse> => {
        const tick = engine.getContext().tickCount;
        const answer = scripts[model]!(tick, heard);
        if (typeof answer["tool"] === "string" && usedTool !== tick) {
          usedTool = tick;
          return { content: "", toolCalls: [{ id: `call-${tick}`, name: answer["tool"], arguments: {} }] };
        }
        return { content: JSON.stringify(answer["tool"] ? { actionType: "observe", content: "ok" } : answer) };
      };
      return { chat, chatWithTools: chat };
    },
    ...config,
  });
  for (const id of Object.keys(scripts)) {
    engine.getLocationIndex().update(id, { latitude: 45, longitude: 9 });
    engine.addAgent({
      id, role: "person", name: id, iterationsPerTick: 1, alwaysThink: true, llm: { model: id }, ...(tools ? { tools } : {}),
    });
  }
  const generator = reportGeneratorPlugin({ engine });
  engine.use(generator.plugin);
  before?.(engine);
  if (shockAt) engine.intervene({ id: "shock", atTick: shockAt, publicEvent: { text: "The well is dry." } });
  await engine.start();
  return generator.getReport()!;
}

const quiet: Script = () => ({ actionType: "observe", content: "ok" });
const speak = (content: string, inResponseTo?: string): Answer => ({
  actionType: "speak", content, ...(inResponseTo ? { metadata: { inResponseTo } } : {}),
});

describe("actions", () => {
  it("counts proposed, rejected, applied and failed ones apart, by tick", async () => {
    const tools: AgentTool[] = [
      { name: "dig", description: "Digs.", inputSchema: { type: "object" }, effect: "simulated-write", execute: async () => { throw new Error("no shovel"); } },
    ];
    const { metrics, summary, agents } = await run({
      tools,
      config: {
        governance: {
          mode: "enforce",
          checks: [({ intent }) => (JSON.stringify(intent.payload).includes("secret") ? { verdict: "blocked", reason: "no secrets" } : undefined)],
        },
      },
      scripts: {
        // Tick 1: applied. Tick 2: rejected. Tick 3: the tool fails, then the answer is applied.
        ada: (tick) => (tick === 1 ? speak("hello") : tick === 2 ? speak("a secret") : { tool: "dig" }),
      },
    });
    expect(metrics.actions).toEqual({ proposed: 4, rejected: 1, applied: 2, failed: 1 });
    expect(metrics.byTick).toEqual([
      expect.objectContaining({ tick: 1, proposed: 1, rejected: 0, applied: 1, failed: 0, violations: 0, stimuli: 1 }),
      expect.objectContaining({ tick: 2, proposed: 1, rejected: 1, applied: 0, failed: 0, violations: 1, stimuli: 0 }),
      expect.objectContaining({ tick: 3, proposed: 2, rejected: 0, applied: 1, failed: 1 }),
    ]);
    expect(summary.totalActions).toBe(3);
    expect(agents[0]!.actions).toMatchObject({ speak: 1, tool_call: 1, observe: 1 });
  });
});

describe("the state of the agents", () => {
  it("is measured at the start and after each tick, the last one included", async () => {
    const { agents, metrics } = await run({
      scripts: { ada: (tick) => ({ actionType: "observe", content: "ok", stateUpdate: { mood: `mood ${tick}`, energy: 100 - tick * 10 } }) },
    });
    expect(agents[0]!.moodTrajectory.map(({ tick, mood }) => [tick, mood])).toEqual([
      [0, "neutral"], [1, "mood 1"], [2, "mood 2"], [3, "mood 3"],
    ]);
    expect(metrics.averageEnergyByTick.at(-1)).toEqual({ tick: 3, avgEnergy: 70 });
  });

  it("does not count the same event again in each partial report", async () => {
    let live: ReturnType<typeof reportGeneratorPlugin>;
    const lengths: number[] = [];
    await run({
      scripts: { ada: quiet },
      config: { governance: { mode: "enforce", checks: [({ tick }) => (tick === 1 ? { verdict: "blocked", reason: "no" } : undefined)] } },
      before: (engine) => {
        live = reportGeneratorPlugin({ engine });
        engine.use({ ...live.plugin, name: "live" });
        engine.on("tick", (tick) => { if (tick > 1) lengths.push(live.getReport()!.timeline.length); });
      },
    });
    expect(lengths).toEqual([1, 1]);
  });
});

describe("messages and replies", () => {
  it("matches a conversation counted by hand", async () => {
    const { metrics } = await run({
      config: { maxTicks: 4 },
      scripts: {
        // 1: a question. 2: a message with no link of its own. 3: a link to nothing. 4: silence.
        ada: (tick) => [speak("Is the well dry?"), speak("I am tired"), speak("As I said", "stim-invented"), quiet(4, () => undefined)][tick - 1]!,
        // 2: answers the question of tick 1. The rest is silence.
        bob: (tick, heard) => (tick === 2 ? speak("Yes, since Monday", heard("ada")) : quiet(tick, heard)),
      },
    });
    expect(metrics.perception).toMatchObject({
      messages: 4, // three of Ada, one of Bob
      links: { explicit: 2, inferred: 0, verified: 1 },
      referenceRate: 0.5,
      replyRate: 0.25, // one message of four was answered
      totalStimuli: 4,
    });
  });

  it("gives a monologue of three messages a reply rate of 0", async () => {
    const { metrics } = await run({ scripts: { ada: (tick, heard) => speak(`Sentence ${tick}`, heard("ada")), bob: quiet } });
    expect(metrics.perception).toMatchObject({
      messages: 3, totalTopics: 1, avgStimuliPerTopic: 3, replyRate: 0, links: { verified: 0, inferred: 0 },
    });
  });

  it("does not count a link inferred by the engine as stated, nor as a reply", async () => {
    const { metrics } = await run({ scripts: { ada: () => speak("Nice weather"), bob: () => speak("I sold a goat") } });
    const { links, messages, replyRate } = metrics.perception!;
    expect(messages).toBe(6);
    expect(links!.explicit).toBe(0);
    expect(links!.inferred).toBeGreaterThan(0);
    expect(replyRate).toBe(0);
  });

  it("does not count a reply to a message the agent did not hear", async () => {
    const { metrics } = await run({
      scripts: { ada: () => speak("Hello?"), bob: (tick, heard) => (tick > 1 ? speak("Hello", heard("ada")) : quiet(tick, heard)) },
      before: (engine) => {
        engine.use({ name: "wall", version: "1", onPerceptDelivered: async () => [] });
      },
    });
    expect(metrics.perception).toMatchObject({ links: { explicit: 2, verified: 0 }, replyRate: 0 });
  });
});

describe("a long run", () => {
  it("has the same totals whatever the engine keeps", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const setup = (stimulusRetentionTicks: number, eventLogMaxSize: number): Setup => ({
      config: {
        maxTicks: 30, eventLogMaxSize,
        interaction: { mode: "perception", defaultSenses: [{ channel: "sound" }], stimulusRetentionTicks, topicWindowTicks: 1 },
        governance: { mode: "enforce", checks: [({ tick, actorId }) => (actorId === "bob" && tick % 3 === 0 ? { verdict: "blocked", reason: "no" } : undefined)] },
      },
      scripts: {
        ada: (tick) => (tick % 5 < 2 ? speak(`Message ${tick}`) : { actionType: "observe", content: "ok" }),
        bob: () => ({ actionType: "observe", content: "ok" }),
      },
    });
    const [short, full] = [await run(setup(2, 10)), await run(setup(30, 10_000))];
    const totals = ({ metrics, summary }: SimulationReport) => {
      const { totalStimuli, stimuliByKind, messages, totalTopics, topics } = metrics.perception!;
      return {
        actions: metrics.actions, byTick: metrics.byTick, violations: metrics.ruleViolations, events: summary.totalEvents,
        totalStimuli, stimuliByKind, messages, totalTopics, sizes: topics!.map((topic) => topic.stimuliCount),
      };
    };
    expect(totals(short)).toEqual(totals(full));
    expect(short.metrics.perception).toMatchObject({ messages: 12, totalStimuli: 12, totalTopics: 7 });
    expect(short.metrics.ruleViolations).toBe(10);
  });
});

describe("a shock", () => {
  const scripts = { ada: (tick: number) => ({ actionType: "observe", content: "ok", stateUpdate: { energy: 100 - tick * 10 } }) };

  it("at tick 1 has no measure before it, instead of a false one", async () => {
    const { shock } = await run({ scripts, shockAt: 1 });
    expect(shock).toMatchObject({ triggerTick: 1, pre: null, deltas: null, recoveryTicks: null, post: { avgEnergy: 80 } });
  });

  it("compares the ticks before it with the ones after", async () => {
    const { shock } = await run({ scripts, shockAt: 3 });
    // Ticks 1 and 2 end with 90 and 80, tick 3 with 70.
    expect(shock).toMatchObject({ pre: { avgEnergy: 85 }, post: { avgEnergy: 70 }, deltas: { avgEnergy: -15 } });
  });
});
