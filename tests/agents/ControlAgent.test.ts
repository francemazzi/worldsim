import { describe, it, expect, vi, beforeEach } from "vitest";
import { ControlAgent } from "../../src/agents/ControlAgent.js";
import { MessageBus } from "../../src/messaging/MessageBus.js";
import type { LLMAdapter, LLMResponse } from "../../src/llm/LLMAdapter.js";
import type { AgentConfig, AgentAction } from "../../src/types/AgentTypes.js";
import type { WorldContext } from "../../src/types/WorldTypes.js";
import type { RulesContext } from "../../src/types/RulesTypes.js";

function makeMockLLM(): LLMAdapter {
  return {
    chat: vi.fn().mockResolvedValue({
      content: '["respectful communication", "contribution frequency"]',
    } satisfies LLMResponse),
    chatWithTools: vi.fn().mockResolvedValue({
      content: '[{"agentId": "p1", "actionType": "speak", "verdict": "approved"}]',
    } satisfies LLMResponse),
  };
}

function makeCtx(tick = 1): WorldContext {
  return {
    worldId: "test-world",
    tickCount: tick,
    startedAt: new Date(),
    metadata: {},
  };
}

function makeRules(): RulesContext {
  return {
    ruleSets: [],
    getRulesForScope: () => [
      {
        id: "r1",
        priority: 1,
        scope: "all" as const,
        instruction: "Be respectful",
        enforcement: "hard" as const,
      },
    ],
    getRuleById: (id) =>
      id === "r1"
        ? {
            id: "r1",
            priority: 1,
            scope: "all" as const,
            instruction: "Be respectful",
            enforcement: "hard" as const,
          }
        : undefined,
  };
}

function makeConfig(): AgentConfig {
  return {
    id: "control-1",
    role: "control",
    name: "Test Control",
    systemPrompt: "You are a governance agent.",
  };
}

describe("ControlAgent", () => {
  let bus: MessageBus;
  let llm: LLMAdapter;

  beforeEach(() => {
    bus = new MessageBus();
    bus.newTick(1);
    llm = makeMockLLM();
  });

  it("bootstrap extracts watch patterns from LLM", async () => {
    const agent = new ControlAgent(makeConfig(), llm, bus);
    agent.start();
    await agent.bootstrap(makeRules());
    expect(llm.chat).toHaveBeenCalledOnce();
  });

  it("tick() returns empty if not active", async () => {
    const agent = new ControlAgent(makeConfig(), llm, bus);
    const actions = await agent.tick(makeCtx(), makeRules());
    expect(actions).toEqual([]);
  });

  it("evaluateActions returns empty array for empty actions", async () => {
    const agent = new ControlAgent(makeConfig(), llm, bus);
    agent.start();
    const results = await agent.evaluateActions([], makeCtx(), makeRules());
    expect(results).toEqual([]);
  });

  describe("verdicts", () => {
    const speak = (actionId: string, content = "hello"): AgentAction =>
      ({ actionId, agentId: "p1", actionType: "speak", payload: { content }, tick: 1 });

    async function evaluate(actions: AgentAction[], answer: string, samplingRate?: number) {
      vi.mocked(llm.chatWithTools).mockResolvedValue({ content: answer });
      const agent = new ControlAgent(makeConfig(), llm, bus);
      agent.start();
      const results = await agent.evaluateActions(actions, makeCtx(), makeRules(), samplingRate);
      return results.map((r) => `${r.actionId} ${r.verdict}`);
    }

    it("are the ones given for each action ID", async () => {
      const answer = JSON.stringify([
        { actionId: "2", verdict: "blocked", reason: "rude" },
        { actionId: "3", verdict: "warned", suggestion: "be kind" },
        { actionId: "1", verdict: "approved", reason: null },
      ]);
      expect(await evaluate([speak("1"), speak("2"), speak("3")], `[Note] Here it is:\n${answer}`))
        .toEqual(["1 approved", "2 blocked", "3 warned"]);
    });

    it.each([
      ["parameters", '{"type":"function","name":"evaluate","parameters":{"actionId":"1","verdict":"blocked"}}'],
      ["a nested function", '{"type":"function","function":{"name":"e","parameters":{"actionId":"1","verdict":"blocked"}}}'],
    ])("are read from the text of a function call with %s", async (_name, answer) => {
      expect(await evaluate([speak("1")], answer)).toEqual(["1 blocked"]);
      expect(await evaluate([speak("2")], answer)).toEqual(["2 undecided"]);
    });

    it("tell apart two identical actions of one agent", async () => {
      const answer = '[{"actionId":"2","verdict":"blocked"},{"actionId":"1","verdict":"approved"}]';
      expect(await evaluate([speak("1"), speak("2")], answer)).toEqual(["1 approved", "2 blocked"]);
    });

    it.each([
      ["empty", ""],
      ["truncated", '[{"actionId":"1","verdict":"appr'],
      ["not JSON", "Everything is approved."],
      ["an empty list", "[]"],
      ["without an ID", '[{"agentId":"p1","actionType":"speak","verdict":"approved"}]'],
      ["for an unknown ID", '[{"actionId":"9","verdict":"approved"}]'],
      ["given twice", '[{"actionId":"1","verdict":"approved"},{"actionId":"1","verdict":"approved"}]'],
      ["an unknown verdict", '[{"actionId":"1","verdict":"fine"}]'],
      ["a list of null", "[null]"],
    ])("are undecided when the answer is %s", async (_name, answer) => {
      expect(await evaluate([speak("1")], answer)).toEqual(["1 undecided"]);
    });

    it("are undecided for the actions the answer leaves out", async () => {
      expect(await evaluate([speak("1"), speak("2")], '[{"actionId":"1","verdict":"approved"}]'))
        .toEqual(["1 approved", "2 undecided"]);
    });

    it("are undecided when the model call fails", async () => {
      vi.mocked(llm.chatWithTools).mockRejectedValue(new Error("offline"));
      const agent = new ControlAgent(makeConfig(), llm, bus);
      agent.start();
      expect(await agent.evaluateActions([speak("1")], makeCtx(), makeRules())).toMatchObject([
        { verdict: "undecided", reason: expect.stringContaining("offline") },
      ]);
    });

    it("say which actions sampling left out", async () => {
      const actions = ["1", "2", "3", "4"].map((id) => speak(id));
      const answer = JSON.stringify(actions.map(({ actionId }) => ({ actionId, verdict: "approved" })));
      const results = await evaluate(actions, answer, 0.5);
      expect(results.filter((r) => r.endsWith(" approved"))).toHaveLength(2);
      expect(results.filter((r) => r.endsWith(" not_evaluated"))).toHaveLength(2);
    });

    it("are not claimed for actions nobody had to evaluate", async () => {
      const observe: AgentAction = { ...speak("1"), actionType: "observe" };
      expect(await evaluate([observe], "")).toEqual(["1 not_evaluated"]);
      expect(llm.chatWithTools).not.toHaveBeenCalled();
    });
  });
});
