import { describe, it, expect, beforeEach } from "vitest";
import { NeedsSatisfierPlugin } from "../../src/plugins/built-in/NeedsSatisfierPlugin.js";
import { NeedsTracker } from "../../src/needs/NeedsTracker.js";
import { TopicTracker } from "../../src/perception/TopicTracker.js";
import { AgentRegistry } from "../../src/agents/AgentRegistry.js";
import type { AgentAction, AgentState } from "../../src/types/AgentTypes.js";
import { ActivityScheduler } from "../../src/scheduling/ActivityScheduler.js";
import type { BaseAgent } from "../../src/agents/BaseAgent.js";

function makeAction(partial: Partial<AgentAction> & { actionType: AgentAction["actionType"]; agentId: string }): AgentAction {
  return {
    payload: null,
    tick: 0,
    metadata: undefined,
    ...partial,
  };
}

function dummyState(agentId: string): AgentState {
  return {
    agentId,
    status: "running",
    currentMessages: [],
    loopCount: 0,
    ephemeralMemory: {},
  };
}

function makeAgent(id: string, energy = 80): BaseAgent {
  return {
    id,
    getInternalState() {
      return {
        mood: "neutral",
        energy,
        goals: [],
        beliefs: {},
        knowledge: {},
        custom: {},
      };
    },
  } as unknown as BaseAgent;
}

describe("NeedsSatisfierPlugin", () => {
  let needs: NeedsTracker;
  let topics: TopicTracker;
  let registry: AgentRegistry;

  beforeEach(() => {
    needs = new NeedsTracker();
    topics = new TopicTracker({ windowTicks: 5 });
    registry = new AgentRegistry();
    needs.initFromTemplate("alice", "humanBasic");
    registry.add(makeAgent("alice"));
  });

  it("eat rule satisfies hunger when payload mentions food", async () => {
    const plugin = new NeedsSatisfierPlugin();
    plugin.onRuntimeReady({ agentRegistry: registry, config: {} as never, needsTracker: needs, topicTracker: topics });

    await plugin.onAgentAction(
      makeAction({ agentId: "alice", actionType: "interact", payload: { content: "Mangio una mela" } }),
      dummyState("alice"),
    );
    needs.tick("alice");
    const hunger = needs.get("alice")!.needs.find((n) => n.id === "hunger")!;
    expect(hunger.value).toBeLessThan(0.2);
  });

  it("drink rule satisfies thirst with English keyword", async () => {
    const plugin = new NeedsSatisfierPlugin();
    plugin.onRuntimeReady({ agentRegistry: registry, config: {} as never, needsTracker: needs, topicTracker: topics });

    await plugin.onAgentAction(
      makeAction({ agentId: "alice", actionType: "interact", payload: "I drink some water" }),
      dummyState("alice"),
    );
    needs.tick("alice");
    const thirst = needs.get("alice")!.needs.find((n) => n.id === "thirst")!;
    expect(thirst.value).toBeLessThan(0.2);
  });

  it("rest rule fires on low energy with finish action", async () => {
    needs.adjust("alice", "fatigue", 0.6);
    registry.clear();
    registry.add(makeAgent("alice", 20));
    const plugin = new NeedsSatisfierPlugin();
    plugin.onRuntimeReady({ agentRegistry: registry, config: {} as never, needsTracker: needs, topicTracker: topics });

    await plugin.onAgentAction(
      makeAction({ agentId: "alice", actionType: "finish", payload: null }),
      dummyState("alice"),
    );
    needs.tick("alice");
    const fatigue = needs.get("alice")!.needs.find((n) => n.id === "fatigue")!;
    expect(fatigue.value).toBeLessThan(0.6);
  });

  it("social rule fires only when topic has multiple participants", async () => {
    const sharedTopicId = "topic-shared";
    topics.ingest({
      id: "stim-1",
      tick: 0,
      kind: "speech",
      channel: "sound",
      source: { kind: "agent", id: "alice" },
      intensity: 1,
      payload: "Ciao",
      topicId: sharedTopicId,
    });
    topics.ingest({
      id: "stim-2",
      tick: 0,
      kind: "speech",
      channel: "sound",
      source: { kind: "agent", id: "bob" },
      intensity: 1,
      payload: "Ehi",
      topicId: sharedTopicId,
    });

    const plugin = new NeedsSatisfierPlugin();
    plugin.onRuntimeReady({ agentRegistry: registry, config: {} as never, needsTracker: needs, topicTracker: topics });

    const initialSocial = needs.get("alice")!.needs.find((n) => n.id === "social")!.value;
    await plugin.onAgentAction(
      makeAction({
        agentId: "alice",
        actionType: "speak",
        payload: "Salve a tutti",
        metadata: { topicId: sharedTopicId } as never,
      }),
      dummyState("alice"),
    );
    needs.tick("alice");
    const social = needs.get("alice")!.needs.find((n) => n.id === "social")!.value;
    expect(social).toBeLessThan(initialSocial + 0.05);
  });

  it("custom rules with defaultRules: false replace the defaults", async () => {
    const customRule = {
      id: "custom-greet",
      match: (a: AgentAction) => a.actionType === "speak",
      apply: (_a: AgentAction, satisfy: (id: string, amt: number) => void) => satisfy("hunger", 0.5),
    };
    const plugin = new NeedsSatisfierPlugin({
      rules: [customRule],
      defaultRules: false,
      structuredRules: false,
    });
    plugin.onRuntimeReady({ agentRegistry: registry, config: {} as never, needsTracker: needs, topicTracker: topics });

    expect(plugin.getRules()).toHaveLength(1);

    await plugin.onAgentAction(
      makeAction({ agentId: "alice", actionType: "speak", payload: "Ciao" }),
      dummyState("alice"),
    );
    needs.tick("alice");
    const hunger = needs.get("alice")!.needs.find((n) => n.id === "hunger")!;
    expect(hunger.value).toBeLessThan(0.2);
  });

  it("does nothing when the agent has no needs registered", async () => {
    const plugin = new NeedsSatisfierPlugin();
    plugin.onRuntimeReady({ agentRegistry: registry, config: {} as never, needsTracker: needs, topicTracker: topics });

    const action = makeAction({ agentId: "stranger", actionType: "interact", payload: "Mangio" });
    const result = await plugin.onAgentAction(action, dummyState("stranger"));
    expect(result).toBe(action);
  });

  describe("one effect per need and action", () => {
    async function after(
      action: Partial<AgentAction> & { actionType: AgentAction["actionType"] },
      options?: ConstructorParameters<typeof NeedsSatisfierPlugin>[0],
    ): Promise<Record<string, number>> {
      needs.set("alice", {
        needs: needs.get("alice")!.needs.map((n) => ({ ...n, value: 0.8 })),
      });
      const plugin = new NeedsSatisfierPlugin(options);
      plugin.onRuntimeReady({ agentRegistry: registry, config: {} as never, needsTracker: needs, topicTracker: topics });
      await plugin.onAgentAction(makeAction({ agentId: "alice", ...action }), dummyState("alice"));
      needs.tick("alice");
      return Object.fromEntries(needs.get("alice")!.needs.map((n) => [n.id, n.value]));
    }

    it("uses the structured rule alone when the keywords match too", async () => {
      const { thirst } = await after({ actionType: "interact", payload: { affordanceVerb: "drink" } });
      expect(thirst).toBeCloseTo(0.462, 10);
    });

    it("falls back to keywords for text", async () => {
      const { thirst } = await after({ actionType: "interact", payload: "drink" });
      expect(thirst).toBeCloseTo(0.512, 10);
    });

    it("reads tool results and counts a repeated verb once", async () => {
      const one = await after({
        actionType: "tool_call",
        payload: { toolResults: ["ok", { verb: "drink" }], summary: "" },
      });
      expect(one.thirst).toBeCloseTo(0.462, 10);
      const two = await after({
        actionType: "tool_call",
        payload: { toolResults: [{ verb: "drink" }, { verb: "drink" }], summary: "" },
      });
      expect(two.thirst).toBeCloseTo(0.462, 10);
    });

    it("applies one effect to each need the action touches", async () => {
      const { hunger, thirst } = await after({
        actionType: "interact",
        payload: { affordanceVerb: "eat", content: "I eat and drink" },
      });
      expect(hunger).toBeCloseTo(0.8 - 0.35 + 0.01, 10);
      expect(thirst).toBeCloseTo(0.8 - 0.3 + 0.012, 10);
    });

    it("gives custom rules precedence, also to switch an effect off", async () => {
      const rule = (amount: number) => ({
        match: () => true,
        apply: (_a: AgentAction, satisfy: (id: string, amt: number) => void) => satisfy("thirst", amount),
      });
      const drink = { actionType: "interact" as const, payload: { affordanceVerb: "drink" } };
      expect((await after(drink, { rules: [rule(0.1)] })).thirst).toBeCloseTo(0.712, 10);
      expect((await after(drink, { rules: [rule(0)] })).thirst).toBeCloseTo(0.812, 10);
    });
  });

  it("sleep lowers fatigue linearly and leaves the base rate alone", async () => {
    const sleeper = {
      ...makeAgent("alice"),
      getConfig: () => ({ schedule: { sleepCycle: { activeFrom: 0, activeTo: 1, period: 100 } } }),
    } as unknown as BaseAgent;
    registry.clear();
    registry.add(sleeper);
    needs.set("alice", {
      needs: [{ id: "fatigue", value: 0.9, decayPerTick: 0.008, regenPerTick: 0.001 }],
    });
    const plugin = new NeedsSatisfierPlugin();
    plugin.onRuntimeReady({
      agentRegistry: registry,
      config: {} as never,
      needsTracker: needs,
      topicTracker: topics,
      activityScheduler: new ActivityScheduler(),
    });

    for (let slept = 1; slept <= 10; slept++) {
      const ticked = needs.tick("alice")!;
      needs.set("alice", await plugin.onNeedsTick("alice", ticked, { worldId: "w", tickCount: 1 + slept } as never));
      const [fatigue] = needs.get("alice")!.needs;
      expect(fatigue!.regenPerTick).toBe(0.001);
      expect(fatigue!.value).toBeCloseTo(0.9 + slept * (0.008 - 0.001 - 0.02), 10);
    }
  });
});
