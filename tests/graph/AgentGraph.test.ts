import { describe, expect, it, vi } from "vitest";
import { runAgentTurn, type AgentTurn } from "../../src/graph/AgentGraph.js";
import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import type { AgentTool } from "../../src/types/PluginTypes.js";
import type { WorldContext } from "../../src/types/WorldTypes.js";

const context = (agent: string, tickCount = 1): WorldContext => ({
  worldId: "w", tickCount, startedAt: new Date(0), metadata: { currentAgentId: agent },
});
const tool = (execute: AgentTool["execute"] = async () => "done", inputSchema = {}): AgentTool =>
  ({ name: "dig", description: "digs", inputSchema, execute });
const call = (id = "1", name = "dig"): LLMResponse => ({ content: "", toolCalls: [{ id, name, arguments: { id } }] });

function turn(answers: LLMResponse[], over: Partial<AgentTurn> = {}) {
  let next = 0;
  const answer = vi.fn(async () => answers[Math.min(next++, answers.length - 1)]!);
  const llm = { chat: answer, chatWithTools: answer };
  const messages = [{ role: "user" as const, content: "hi" }];
  return { answer, run: () => runAgentTurn({ llm, tools: [], maxIterations: 3, worldContext: context("a"), messages, ...over }) };
}

describe("runAgentTurn", () => {
  it("gives the same result with and without the graph for the same answer", async () => {
    const answer = { content: '{"actionType":"speak","content":"hello"}' };
    const direct = await turn([answer]).run();
    const throughGraph = await turn([answer], { tools: [tool()] }).run();
    expect(direct).toEqual({
      messages: [{ role: "user", content: "hi" }, { role: "assistant", content: answer.content }],
      toolResults: [],
      invalidToolCalls: [],
    });
    expect(throughGraph).toMatchObject(direct);
  });

  it("keeps apart two agents that use the graph at the same time", async () => {
    const seen: unknown[] = [];
    const slow = tool(async (input, ctx) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      seen.push([ctx.metadata.currentAgentId, ctx.tickCount, input]);
      return ctx.metadata.currentAgentId;
    });
    const results = await Promise.all(["ada", "bob"].map((agent, i) =>
      turn([call(agent), { content: "ok" }], { tools: [slow], worldContext: context(agent, i + 1) }).run()));
    expect(results.map((result) => result.toolResults)).toEqual([["ada"], ["bob"]]);
    expect(seen).toEqual([["ada", 1, { id: "ada" }], ["bob", 2, { id: "bob" }]]);
  });

  it("always sends the tools of this turn", async () => {
    const [before, after] = [tool(undefined, { v: 1 }), tool(undefined, { v: 2 })];
    for (const current of [before, after]) {
      const { answer, run } = turn([{ content: "ok" }], { tools: [current] });
      await run();
      expect(answer).toHaveBeenCalledWith([{ role: "user", content: "hi" }], [current]);
    }
  });

  it("stops at the iteration limit", async () => {
    const execute = vi.fn(async () => "again");
    const { answer, run } = turn([call()], { tools: [tool(execute)], maxIterations: 2 });
    const result = await run();
    expect(answer).toHaveBeenCalledTimes(2);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(result.messages.at(-1)!.role).toBe("tool");
  });

  it("tells the model about a tool that fails or does not exist", async () => {
    const broken = tool(async () => { throw new Error("broken spade"); });
    const result = await turn([call(), call("2", "fly"), { content: "ok" }], { tools: [broken] }).run();
    expect(result.toolResults).toEqual([{ error: "broken spade" }, { error: 'Tool "fly" not found' }]);
    expect(result.messages.at(-1)).toEqual({ role: "assistant", content: "ok" });
  });
});
