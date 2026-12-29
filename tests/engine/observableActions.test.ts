import { afterEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import type { AgentAction, AgentMessage } from "../../src/types/AgentTypes.js";

const SECRET = "RESULT-4711";

/** `a` reads a secret with a tool in tick 1, then answers with `afterTool`. `b` watches. */
async function run(mode: "legacy" | "perception", afterTool: string) {
  const prompts: string[] = [];
  const actions: AgentAction[] = [];
  const stimuli: unknown[] = [];
  const answerAsA = (messages: AgentMessage[]): LLMResponse => {
    if (messages.some((m) => m.role === "tool")) return { content: afterTool };
    return { content: "", toolCalls: [{ id: "1", name: "read_diary", arguments: {} }] };
  };
  const engine = new WorldEngine({
    initiativeInterval: 1,
    worldId: "observable",
    maxTicks: 2,
    maxConcurrentAgents: 1,
    llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
    adapterFactory: ({ model }) => {
      const chat = async (messages: AgentMessage[]): Promise<LLMResponse> => {
        if (model === "a") return answerAsA(messages);
        prompts.push(messages.map((m) => m.content).join("\n"));
        return { content: '{"actionType":"observe","content":"ok"}' };
      };
      return { chat, chatWithTools: chat };
    },
    interaction: {
      mode,
      defaultSenses: [{ channel: "sound" }, { channel: "sight" }, { channel: "language" }],
    },
  });
  engine.use({
    name: "recorder",
    version: "1.0.0",
    onAgentAction: async (action) => {
      actions.push(action);
      return action;
    },
    onStimulusEmit: async (stimulus) => {
      stimuli.push(stimulus);
      return stimulus;
    },
  });
  for (const id of ["a", "b"]) {
    engine.addAgent({
      id,
      role: "person",
      name: id,
      llm: { model: id },
      profile: {
        name: id,
        personality: [],
        goals: ["live"],
        location: { current: { latitude: 45, longitude: 9 } },
      },
      ...(id === "a"
        ? {
            tools: [
              { name: "read_diary", description: "Reads", inputSchema: {}, execute: async () => ({ text: SECRET }) },
            ],
          }
        : {}),
    });
  }
  const heard: string[] = [];
  engine.getMessageBus().subscribe("b", (message) => heard.push(message.content));
  await engine.start();
  return {
    prompts: prompts.join("\n"),
    stimuli,
    heard,
    byA: actions.filter((action) => action.agentId === "a" && action.tick === 1),
  };
}

describe("what other agents can notice", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(["legacy", "perception"] as const)(
    "%s: a tool result stays with the caller, and what it says next is delivered",
    async (mode) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const result = await run(mode, '{"actionType":"speak","content":"Good morning"}');

      expect(result.byA).toMatchObject([
        { actionType: "tool_call", payload: { toolResults: [{ text: SECRET }], summary: "" } },
        { actionType: "speak", payload: "Good morning" },
      ]);
      expect(result.heard).toEqual(['"Good morning"', '"Good morning"']);
      expect(result.prompts).toContain("Good morning");
      for (const seen of [result.prompts, JSON.stringify(result.stimuli), result.heard.join()]) {
        expect(seen).not.toContain(SECRET);
      }
    },
  );

  it("perception: a physical act is seen, not heard", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await run("perception", '{"actionType":"interact","content":"I cook soup"}');

    expect(result.stimuli).toMatchObject([
      { kind: "action", channel: "sight", payload: "I cook soup" },
      { kind: "action", channel: "sight", payload: "I cook soup" },
    ]);
    expect(result.heard).toEqual([]);
    expect(result.prompts).toMatch(/you see a.*: I cook soup/);
    expect(result.prompts).not.toContain('says: "I cook soup"');
  });

  it.each(["observe", "finish"])("%s after a tool stays private", async (actionType) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await run("perception", JSON.stringify({ actionType, content: "THOUGHT" }));

    expect(result.byA).toMatchObject([{ actionType: "tool_call", payload: { summary: "THOUGHT" } }]);
    expect(result.stimuli).toEqual([]);
    expect(result.prompts).not.toContain("THOUGHT");
  });
});
