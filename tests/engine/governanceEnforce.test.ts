import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMResponse, ToolCall } from "../../src/llm/LLMAdapter.js";
import type { Message } from "../../src/messaging/Message.js";
import type { NeedsTracker } from "../../src/needs/NeedsTracker.js";
import { NeedsSatisfierPlugin } from "../../src/plugins/built-in/NeedsSatisfierPlugin.js";
import { privacyCompliancePlugin } from "../../src/plugins/built-in/PrivacyCompliancePlugin.js";
import { InMemoryGraphStore } from "../../src/stores/InMemoryGraphStore.js";
import { InMemoryMemoryStore } from "../../src/stores/InMemoryMemoryStore.js";
import type { AgentAction, AgentMessage } from "../../src/types/AgentTypes.js";
import type { ActionProposal, GovernanceConfig } from "../../src/types/GovernanceTypes.js";
import type { AgentTool, WorldSimPlugin } from "../../src/types/PluginTypes.js";
import type { WorldConfig } from "../../src/types/WorldTypes.js";

const MARKER = "MARKER-42";
const SPEAK = JSON.stringify({
  actionType: "speak",
  content: `hello ${MARKER}`,
  stateUpdate: { mood: "furious", beliefs: { plan: MARKER } },
});
const OBSERVE = '{"actionType":"observe","content":"ok"}';

interface Judged {
  actionId: string;
  actionType: string;
  payload: unknown;
}
type Judge = (action: Judged, index: number) => object | undefined;

const approve: Judge = ({ actionId }) => ({ actionId, verdict: "allowed" });
const block: Judge = ({ actionId }) => ({ actionId, verdict: "blocked", reason: "too rude" });

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** `a` follows `script` (its answers, in order), `b` only observes, `governor` judges with `judge`. */
async function run(options: {
  script: (string | ToolCall[])[];
  judge?: Judge | string;
  governance?: GovernanceConfig;
  config?: Partial<WorldConfig>;
  tools?: AgentTool[];
  plugins?: WorldSimPlugin[];
  maxTicks?: number;
  governor?: boolean;
  onTick?: (tick: number, engine: WorldEngine) => void;
}) {
  const script = [...options.script];
  const prompts: Record<string, { tick: number; text: string }[]> = { a: [], b: [], governor: [] };
  const judged: Judged[] = [];
  const memoryStore = new InMemoryMemoryStore();
  const graphStore = new InMemoryGraphStore();
  const engine: WorldEngine = new WorldEngine({
    worldId: "enforce",
    maxTicks: options.maxTicks ?? 1,
    maxConcurrentAgents: 1,
    llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
    memoryStore,
    graphStore,
    ...(options.governance ? { governance: options.governance } : {}),
    ...options.config,
    adapterFactory: ({ model }) => {
      const chat = async (messages: AgentMessage[]): Promise<LLMResponse> => {
        prompts[model]?.push({
          tick: engine.getMessageBus().currentTick, text: messages.map((m) => m.content).join("\n"),
        });
        if (model === "governor") {
          if (typeof options.judge === "string") return { content: options.judge };
          const actions = messages.at(-1)!.content.split("\n")
            .flatMap((line) => line.startsWith("{") ? [JSON.parse(line) as Judged] : []);
          judged.push(...actions);
          return { content: JSON.stringify(actions.map(options.judge ?? approve).filter(Boolean)) };
        }
        const next = model === "a" ? script.shift() ?? OBSERVE : OBSERVE;
        return typeof next === "string" ? { content: next } : { content: "", toolCalls: next };
      };
      return { chat, chatWithTools: chat };
    },
  });
  engine.intervene({
    id: "rule",
    rulesPatch: { add: [{ id: "r", priority: 1, scope: "all", instruction: "Be kind", enforcement: "hard" }] },
  });
  for (const plugin of options.plugins ?? []) engine.use(plugin);
  for (const id of ["a", "b"]) {
    engine.addAgent({
      id, role: "person", name: id, iterationsPerTick: 1, llm: { model: id },
      ...(id === "a" ? { tools: options.tools ?? [] } : {}),
      initialState: { mood: "neutral", energy: 90, goals: ["talk"] },
    });
  }
  if (options.governor !== false) {
    engine.addAgent({ id: "governor", role: "control", name: "governor", llm: { model: "governor" } });
  }
  const received: Message[] = [];
  engine.getMessageBus().subscribe("b", (message) => {
    received.push(message);
  });
  if (options.onTick) engine.on("tick", (tick) => options.onTick!(tick, engine));
  await engine.start();
  const log = engine.getEventLog();
  return {
    engine, prompts, judged, log,
    outcomes: log.filter((e) => e.agentId === "a" && e.type.startsWith("action:"))
      .map((e) => `${e.type} ${(e.payload as { verdict?: string }).verdict ?? ""}`.trim()),
    messages: received,
    memories: await memoryStore.query({ agentId: "a", limit: 50 }),
    relationships: [
      ...await graphStore.getRelationships({ agentId: "a" }),
      ...await graphStore.getRelationships({ agentId: "b" }),
    ],
    promptsOf: (id: string) => prompts[id]!.map((p) => p.text).join("\n"),
  };
}

function writeTool(overrides: Partial<AgentTool> = {}) {
  const execute = vi.fn(async (_input: unknown): Promise<unknown> => ({ done: true }));
  const tool: AgentTool = {
    name: "transfer",
    description: "Moves money",
    inputSchema: { type: "object", properties: { amount: { type: "number" } }, required: ["amount"] },
    execute,
    ...overrides,
  };
  return { tool, execute };
}
const call = (id: string, amount = 5): ToolCall => ({ id, name: "transfer", arguments: { amount } });
const enforce: GovernanceConfig = { mode: "enforce" };

describe.each(["legacy", "perception"] as const)("a blocked speak in enforce mode (%s)", (mode) => {
  const config: Partial<WorldConfig> = {
    interaction: { mode, defaultSenses: [{ channel: "language" }], disableBroadcastFallback: false },
  };

  it("leaves no message, stimulus, memory, relationship or state change", async () => {
    const result = await run({ governance: enforce, judge: block, script: [SPEAK], config, maxTicks: 2 });
    expect(result.outcomes[0]).toBe("action:blocked blocked");
    expect(result.messages).toEqual([]);
    expect(result.engine.getStimulusBus().getForTick(1)).toEqual([]);
    expect(JSON.stringify(result.memories)).not.toContain(MARKER);
    expect(result.relationships).toEqual([]);
    expect(result.engine.agent("a").getInternalState()).toMatchObject({ mood: "neutral", beliefs: {} });
    expect(result.promptsOf("b")).not.toContain(MARKER);
  });

  it("does all of that when it is allowed", async () => {
    const result = await run({ governance: enforce, script: [SPEAK], config, maxTicks: 2 });
    expect(result.outcomes[0]).toBe("action:executed allowed");
    expect(result.messages).toHaveLength(1);
    expect(result.promptsOf("b")).toContain(MARKER);
    expect(JSON.stringify(result.memories)).toContain(MARKER);
    expect(result.relationships).not.toEqual([]);
    expect(result.engine.agent("a").getInternalState()).toMatchObject({ mood: "furious" });
  });
});

describe("enforce mode", () => {
  it("never runs a blocked write tool, and stores nothing about it", async () => {
    const { tool, execute } = writeTool();
    const result = await run({ governance: enforce, judge: block, tools: [tool], script: [[call("1")]] });
    expect(execute).not.toHaveBeenCalled();
    expect(result.outcomes[0]).toBe("action:blocked blocked");
    expect(JSON.stringify(result.memories)).not.toContain("transfer");
  });

  it("runs an allowed write tool once, with the arguments that were judged", async () => {
    const { tool, execute } = writeTool();
    const result = await run({ governance: enforce, tools: [tool], script: [[call("1", 7)]] });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![0]).toEqual({ amount: 7 });
    expect(result.judged[0]!.payload).toEqual({ toolName: "transfer", input: { amount: 7 } });
  });

  it("tells two identical calls apart: one effect, one rejection", async () => {
    const { tool, execute } = writeTool();
    const result = await run({
      governance: enforce, tools: [tool], script: [[call("1"), call("2")]],
      judge: (action, i) => (i === 0 ? approve(action, i) : block(action, i)),
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.log.filter((e) => e.type === "action:blocked")).toHaveLength(1);
  });

  it("does not ask about read-only tools", async () => {
    const { tool, execute } = writeTool({ readOnly: true });
    const result = await run({ governance: enforce, judge: block, tools: [tool], script: [[call("1")]] });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.judged).toEqual([]);
  });

  it("judges what the agent says after a tool on its own", async () => {
    const { tool, execute } = writeTool();
    const result = await run({
      governance: enforce, tools: [tool], script: [[call("1")], SPEAK],
      judge: (action, i) => (action.actionType === "speak" ? block(action, i) : approve(action, i)),
    });
    expect(execute).toHaveBeenCalledTimes(1);
    expect(result.outcomes).toEqual(["action:executed allowed", "action:blocked blocked"]);
    expect(result.messages).toEqual([]);
    expect(result.engine.agent("a").getInternalState().mood).toBe("neutral");
  });

  it("applies a warned action and keeps the warning with it", async () => {
    const batch: AgentAction[] = [];
    const result = await run({
      governance: enforce, script: [SPEAK], maxTicks: 1,
      judge: ({ actionId }) => ({ actionId, verdict: "warned", suggestion: "calm down" }),
      plugins: [{
        name: "batch", version: "1", onAgentActionsBatch: async (actions) => {
          batch.push(...actions);
        },
      }],
    });
    expect(result.messages).toHaveLength(1);
    expect(result.outcomes).toEqual(["action:warned warned"]);
    expect(batch.find((a) => a.agentId === "a")!.governance).toEqual({ verdict: "warned", suggestion: "calm down" });
    expect(JSON.stringify(result.messages)).not.toContain("calm down");
  });

  it.each([
    ["is not JSON", "All fine!"],
    ["is empty", ""],
    ["leaves the action out", "[]"],
    ["has no action ID", '[{"verdict":"allowed"}]'],
  ])("rejects the action when the verdict %s", async (_name, judge) => {
    const result = await run({ governance: enforce, judge, script: [SPEAK] });
    expect(result.messages).toEqual([]);
    expect(result.outcomes).toEqual(["action:blocked undecided"]);
  });

  it("rejects when the control agent is paused or stopped", async () => {
    for (const command of ["pauseAgent", "stopAgent"] as const) {
      const result = await run({
        governance: enforce, script: [SPEAK], onTick: (_tick, engine) => engine[command]("governor"),
      });
      expect(result.messages).toEqual([]);
      expect(result.outcomes).toEqual(["action:blocked undecided"]);
    }
  });

  it("ignores sampling", async () => {
    const { tool } = writeTool();
    const result = await run({
      governance: enforce, config: { controlSamplingRate: 0.1 }, tools: [tool],
      script: [[call("1"), call("2"), call("3")]],
    });
    expect(result.judged).toHaveLength(3);
  });

  it("tells the agent why on its next tick, once", async () => {
    const result = await run({ governance: enforce, judge: block, script: [SPEAK], maxTicks: 3 });
    const told = result.prompts.a!.filter((p) => p.text.includes("too rude")).map((p) => p.tick);
    expect(told).toEqual([2]);
    expect(result.promptsOf("b")).not.toContain("too rude");
  });

  it("does not let plugins act on a rejected action", async () => {
    const seen: string[] = [];
    const plugin: WorldSimPlugin = {
      name: "effects", version: "1", onAgentAction: async (action) => {
        seen.push(`${action.agentId}:${action.actionType}`);
        return action;
      },
    };
    await run({ governance: enforce, judge: block, script: [SPEAK], plugins: [plugin] });
    expect(seen).toEqual(["b:observe"]);
  });

  it("applies checks written in code before asking anybody", async () => {
    const proposals: ActionProposal[] = [];
    const { tool, execute } = writeTool();
    const result = await run({
      tools: [tool], script: [[call("1", 500), call("2", 1)]],
      governance: {
        mode: "enforce",
        checks: [(proposal) => {
          proposals.push(proposal);
          const { input } = proposal.intent.payload as { input?: { amount: number } };
          return input && input.amount > 100 ? { verdict: "blocked", reason: "over the limit" } : undefined;
        }],
      },
    });
    expect(execute.mock.calls.map(([input]) => input)).toEqual([{ amount: 1 }]);
    expect(result.judged).toHaveLength(1);
    expect(proposals[0]).toMatchObject({ actionId: "a:1:1", actorId: "a", tick: 1, round: 0, observedIds: [] });
  });

  it("rejects a call with missing arguments, a refused validation or a failing check", async () => {
    const missing = writeTool();
    await run({ governance: enforce, tools: [missing.tool], script: [[{ id: "1", name: "transfer", arguments: {} }]] });
    expect(missing.execute).not.toHaveBeenCalled();

    const refused = writeTool({ validate: async () => "no such account" });
    const result = await run({ governance: enforce, tools: [refused.tool], script: [[call("1")]] });
    expect(refused.execute).not.toHaveBeenCalled();
    expect(result.judged).toEqual([]);
    expect(result.promptsOf("a")).toContain("no such account");

    const failing = writeTool();
    await run({
      governance: { mode: "enforce", checks: [() => { throw new Error("bug"); }] },
      tools: [failing.tool], script: [[call("1")]],
    });
    expect(failing.execute).not.toHaveBeenCalled();
  });

  it("applies checks also without a control agent", async () => {
    const result = await run({
      governor: false, script: [SPEAK],
      governance: { mode: "enforce", checks: [() => ({ verdict: "blocked", reason: "curfew" })] },
    });
    expect(result.messages).toEqual([]);
  });
});

describe("privacy in enforce mode", () => {
  const plugin = (consent: "accepted" | "rejected" = "accepted") => privacyCompliancePlugin({
    privacyConfig: {
      regulatoryProfile: "gdpr", policyVersion: "v1", consentMode: "soft_gate",
      defaults: { redactionLevel: "partial" }, categories: { tool_inputs: { required: true } },
    },
    resolveConsent: async () => consent,
  });

  it("redacts speech before the control agent, the recipients and the memory get it", async () => {
    const result = await run({ governance: enforce, script: [SPEAK], plugins: [plugin()], maxTicks: 2 });
    expect(result.messages).toHaveLength(1);
    for (const seen of [result.messages, result.memories, result.promptsOf("b"), result.promptsOf("governor")]) {
      expect(JSON.stringify(seen)).not.toContain(MARKER);
    }
  });

  it("redacts the text of a tool call before the tool runs, and runs nothing without consent", async () => {
    const send: ToolCall = { id: "1", name: "transfer", arguments: { amount: 1, body: MARKER } };
    const allowed = writeTool();
    await run({ governance: enforce, tools: [allowed.tool], script: [[send]], plugins: [plugin()] });
    expect(allowed.execute.mock.calls[0]![0]).toEqual({ amount: 1, body: "[REDACTED]" });

    const refused = writeTool({ readOnly: true });
    await run({ governance: enforce, tools: [refused.tool], script: [[send]], plugins: [plugin("rejected")] });
    expect(refused.execute).not.toHaveBeenCalled();
  });
});

describe("observe mode", () => {
  it("records the verdict and lets the action happen", async () => {
      const { tool, execute } = writeTool();
      const result = await run({
        governance: { mode: "observe" }, judge: block, tools: [tool], maxTicks: 2,
        script: [[call("1")], SPEAK],
      });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(result.promptsOf("b")).toContain(MARKER);
      expect(result.promptsOf("a")).not.toContain("too rude");
      expect(result.log.filter((e) => e.type.startsWith("action:")).map((e) => `${e.tick} ${e.agentId} ${e.type}`))
        .toEqual([
          "1 a action:blocked", "1 a action:blocked", "1 b action:executed",
          "2 a action:executed", "2 b action:executed",
        ]);
  });

  it("refuses an unknown mode, and checks that would never run", () => {
    const make = (governance: unknown) => () => new WorldEngine({
      llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
      governance: governance as GovernanceConfig,
    });
    expect(make({ mode: "enforced" })).toThrow(/observe/);
    expect(make({ mode: "observe", checks: [() => undefined] })).toThrow(/enforce/);
  });
});

describe("without a mode", () => {
  const curfew: GovernanceConfig = { checks: [() => ({ verdict: "blocked", reason: "curfew" })] };

  it("enforces in a world with a control agent", async () => {
    const result = await run({ judge: block, script: [SPEAK], maxTicks: 2 });
    expect(result.outcomes[0]).toBe("action:blocked blocked");
    expect(result.promptsOf("b")).not.toContain(MARKER);
  });

  it("lets everything happen in a world without one", async () => {
    const result = await run({ governor: false, script: [SPEAK], maxTicks: 2 });
    expect(result.outcomes[0]).toBe("action:executed");
    expect(result.promptsOf("b")).toContain(MARKER);
  });

  it("applies checks with a control agent, and refuses to start where they would never run", async () => {
    expect((await run({ governance: curfew, script: [SPEAK] })).messages).toEqual([]);
    await expect(run({ governance: curfew, governor: false, script: [SPEAK] })).rejects.toThrow(/enforce/);
  });

  it("still reads the word of the versions before 2.0", async () => {
    const result = await run({ judge: ({ actionId }) => ({ actionId, verdict: "approved" }), script: [SPEAK] });
    expect(result.outcomes).toEqual(["action:executed allowed"]);
  });
});

describe("the phases of a plugin", () => {
  const DRINK = JSON.stringify({ actionType: "interact", content: "I drink some water" });

  /** Writes down each phase of the actions of `a`. */
  function recorder(objection?: string) {
    const phases: string[] = [];
    const note = (phase: string, action: AgentAction) => {
      if (action.agentId === "a") phases.push(`${phase} ${action.actionType}`);
    };
    const plugin: WorldSimPlugin = {
      name: "recorder", version: "1",
      async onActionProposed(action) { note("proposed", action); return action; },
      async validate(action) {
        note("validate", action);
        return objection && action.agentId === "a" ? { verdict: "blocked", reason: objection } : undefined;
      },
      async afterCommit(action) { note("committed", action); },
      async onRejected(action, { verdict, reason }) { note(`rejected (${verdict}: ${reason})`, action); },
    };
    return { plugin, phases };
  }

  it("run in order, and only the validation can be repeated", async () => {
    const { plugin, phases } = recorder();
    const { tool } = writeTool();
    await run({ governance: enforce, plugins: [plugin], script: [[call("1")], SPEAK], tools: [tool] });
    // Somebody else acted between the first validation and the moment to act.
    expect(phases.filter((phase, i) => phase !== phases[i - 1])).toEqual([
      "proposed tool_call", "validate tool_call", "committed tool_call",
      "proposed speak", "validate speak", "committed speak",
    ]);
  });

  it("end with a rejection when a control agent blocks the action", async () => {
    const { plugin, phases } = recorder();
    await run({ governance: enforce, judge: block, plugins: [plugin], script: [SPEAK] });
    expect(phases).toEqual(["proposed speak", "validate speak", "rejected (blocked: too rude) speak"]);
  });

  it("let a plugin object, without asking a control agent", async () => {
    const { plugin, phases } = recorder("no water left");
    const { judged, outcomes } = await run({ governance: enforce, plugins: [plugin], script: [DRINK] });
    expect(phases).toEqual(["proposed interact", "validate interact", "rejected (blocked: no water left) interact"]);
    expect(outcomes).toEqual(["action:blocked blocked"]);
    expect(judged).toEqual([]);
  });

  it("reject the action when a validation throws", async () => {
    const { plugin, phases } = recorder();
    const result = await run({
      governance: enforce, script: [SPEAK],
      plugins: [plugin, { name: "broken", version: "1", validate: async () => { throw new Error("no database"); } }],
    });
    expect(result.outcomes).toEqual(["action:blocked undecided"]);
    expect(phases.at(-1)).toContain("rejected (undecided: a check failed: no database)");
    expect(result.messages).toEqual([]);
    expect(result.log.filter((e) => e.type === "plugin:error").map((e) => e.payload)).toContainEqual(
      expect.objectContaining({ plugin: "broken", hook: "validate", error: "no database", durationMs: expect.any(Number) }));
    expect(result.engine.getPluginStats()["broken"]!.errors).toBeGreaterThan(0);
  });

  it("commit every action in observe mode, where a verdict comes too late", async () => {
    const { plugin, phases } = recorder("never asked");
    await run({ governance: { mode: "observe" }, judge: block, plugins: [plugin], script: [SPEAK] });
    expect(phases).toEqual(["committed speak"]);
  });

  it.each([["is rejected", block, 0.8], ["is allowed", approve, 0]] as const)("change the thirst only after the commit: the drink %s", async (_verdict, judge, expected) => {
    let tracker: NeedsTracker | undefined;
    const setUp = {
      name: "thirst", version: "1",
      onRuntimeReady: (ready: { needsTracker: NeedsTracker }) => { tracker = ready.needsTracker; },
      onWorldTick: async () => tracker!.set("a", { needs: [{ id: "thirst", value: 0.8, decayPerTick: 0, regenPerTick: 0 }] as never }),
    };
    await run({
      governance: enforce, judge, script: [DRINK], config: { interaction: { mode: "perception" } },
      plugins: [setUp as unknown as WorldSimPlugin, new NeedsSatisfierPlugin()],
    });
    const { value } = tracker!.get("a")!.needs[0]!;
    if (expected === 0) expect(value).toBeLessThan(0.8);
    else expect(value).toBe(expected);
  });

  it("leave a plugin written for onAgentAction working, on allowed actions only", async () => {
    const legacy = () => {
      const seen: string[] = [];
      const plugin: WorldSimPlugin = {
        name: "legacy", version: "1",
        async onAgentAction(action) {
          if (action.agentId === "a") seen.push(action.actionType);
          return action;
        },
      };
      return { plugin, seen };
    };
    const allowed = legacy();
    await run({ governance: enforce, plugins: [allowed.plugin], script: [SPEAK] });
    expect(allowed.seen).toEqual(["speak"]);
    const blocked = legacy();
    await run({ governance: enforce, judge: block, plugins: [blocked.plugin], script: [SPEAK] });
    expect(blocked.seen).toEqual([]);
  });
});
