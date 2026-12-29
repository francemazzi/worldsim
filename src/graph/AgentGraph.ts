import { Annotation, StateGraph, START, END, type LangGraphRunnableConfig } from "@langchain/langgraph";
import type { LLMAdapter, LLMResponse, ToolCall } from "../llm/LLMAdapter.js";
import { TokenBudgetExceededError } from "../scheduling/TokenBudgetTracker.js";
import { effectOf, isReadOnly } from "../tools/toolEffects.js";
import type { AgentTool } from "../types/PluginTypes.js";
import type { AgentMessage } from "../types/AgentTypes.js";
import type { WorldContext } from "../types/WorldTypes.js";
import { promptsFor, type Prompts } from "../prompts/index.js";
import { DEFAULT_LOCALE } from "../prompts/locale.js";

export const AgentStateAnnotation = Annotation.Root({
  messages: Annotation<AgentMessage[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  loopCount: Annotation<number>({
    reducer: (_prev, next) => next,
    default: () => 0,
  }),
  shouldFinish: Annotation<boolean>({
    reducer: (_prev, next) => next,
    default: () => false,
  }),
  toolResults: Annotation<unknown[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  /** Tool calls that were not executed because their arguments were unusable. */
  invalidToolCalls: Annotation<string[]>({
    reducer: (prev, next) => [...prev, ...next],
    default: () => [],
  }),
  pendingToolCalls: Annotation<ToolCall[]>({
    reducer: (_prev, next) => next,
    default: () => [],
  }),
});

export type AgentGraphState = typeof AgentStateAnnotation.State;

/** One turn of one agent. Everything that belongs to the agent and to the tick is here. */
export interface AgentTurn {
  llm: LLMAdapter;
  tools: AgentTool[];
  maxIterations: number;
  worldContext: WorldContext;
  messages: AgentMessage[];
  /** Runs a tool. Default: just executes it. */
  runTool?: ((tool: AgentTool, input: unknown, ctx: WorldContext) => Promise<unknown>) | undefined;
  /** Asked before the tool calls of a round run. One function per call, in the same order, decides just before it runs. */
  reviewToolCalls?: ((
    calls: { tool: AgentTool; input: unknown }[],
  ) => Promise<Array<() => Promise<ToolCallDecision>>>) | undefined;
  /** Runs what can change the world when nobody else is changing or reading it. Default: at once. */
  exclusive?: (<T>(work: () => Promise<T>) => Promise<T>) | undefined;
  /** What the model is told about its calls. */
  prompts?: Prompts["tools"] | undefined;
}

export type AgentTurnResult = Pick<AgentGraphState, "messages" | "toolResults" | "invalidToolCalls">;

/** `input` is what the tool may run with. */
export type ToolCallDecision = { allowed: true; input: unknown } | { allowed: false; reason: string };

function shouldContinue(state: AgentGraphState): "execute_tool" | typeof END {
  if (state.shouldFinish || state.loopCount >= 10) return END;
  if (state.pendingToolCalls.length > 0) return "execute_tool";
  return END;
}

function turnOf(config: LangGraphRunnableConfig): AgentTurn {
  return (config.configurable as { turn: AgentTurn }).turn;
}

async function think(
  state: AgentGraphState,
  config: LangGraphRunnableConfig,
): Promise<Partial<AgentGraphState>> {
  const { llm, tools, maxIterations } = turnOf(config);
  if (state.loopCount >= maxIterations) {
    return { shouldFinish: true };
  }

  let response: LLMResponse;
  try {
    response = tools.length > 0
      ? await llm.chatWithTools(state.messages, tools)
      : await llm.chat(state.messages);
  } catch (error) {
    // The tools of the previous rounds have run: the turn ends with their results.
    if (error instanceof TokenBudgetExceededError && state.loopCount > 0) return { shouldFinish: true };
    throw error;
  }

  if (response.toolCalls?.length) {
    const assistantMsg: AgentMessage = {
      role: "assistant",
      content: response.content,
      toolCalls: response.toolCalls.map((tc) => ({
        id: tc.id,
        name: tc.name,
        arguments: JSON.stringify(tc.arguments),
      })),
    };
    return {
      messages: [assistantMsg],
      pendingToolCalls: response.toolCalls,
      loopCount: state.loopCount + 1,
    };
  }

  return {
    messages: [{ role: "assistant" as const, content: response.content }],
    shouldFinish: true,
    loopCount: state.loopCount + 1,
    pendingToolCalls: [],
  };
}

async function reviewCalls(
  calls: ToolCall[],
  tools: ReadonlyMap<string, AgentTool>,
  review: AgentTurn["reviewToolCalls"],
  noDecision: string,
): Promise<Map<ToolCall, () => Promise<ToolCallDecision>>> {
  if (!review) return new Map();
  const runnable = calls.flatMap((call) => {
    const tool = tools.get(call.name);
    return tool && !call.argumentsError ? [{ call, tool, input: call.arguments }] : [];
  });
  if (runnable.length === 0) return new Map();
  const decisions = await review(runnable);
  return new Map(runnable.map(({ call }, i) => [
    call,
    decisions[i] ?? (async () => ({ allowed: false, reason: noDecision })),
  ]));
}

async function executeTool(
  state: AgentGraphState,
  config: LangGraphRunnableConfig,
): Promise<Partial<AgentGraphState>> {
  const {
    tools, worldContext, reviewToolCalls,
    runTool = (tool, input, ctx) => tool.execute(input, ctx),
    exclusive = (work) => work(),
    prompts = promptsFor(DEFAULT_LOCALE).tools,
  } = turnOf(config);
  const toolMap = new Map(tools.map((tool) => [tool.name, tool]));
  const results: unknown[] = [];
  const messages: AgentMessage[] = [];
  const invalidToolCalls: string[] = [];
  const reviews = await reviewCalls(state.pendingToolCalls, toolMap, reviewToolCalls, prompts.noDecision);

  const reply = (call: ToolCall, content: string): void => {
    messages.push({ role: "tool", content, toolCallId: call.id, name: call.name });
  };
  const run = async (call: ToolCall, tool: AgentTool, decision: ToolCallDecision | undefined): Promise<void> => {
    if (decision?.allowed === false) {
      // Nothing happened, so there is no result: only the model is told.
      reply(call, prompts.rejected(decision.reason));
      return;
    }
    try {
      const result = await runTool(tool, decision ? decision.input : call.arguments, worldContext);
      results.push(result);
      reply(call, typeof result === "string" ? result : JSON.stringify(result));
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      results.push({ error });
      reply(call, prompts.failed(error));
    }
  };
  const runCall = async (call: ToolCall): Promise<void> => {
    const tool = toolMap.get(call.name);
    if (call.argumentsError) {
      const error = prompts.invalid(call.name, call.argumentsError);
      invalidToolCalls.push(error);
      results.push({ error });
      reply(call, prompts.failed(error));
    } else if (!tool) {
      const error = prompts.notFound(call.name);
      results.push({ error });
      reply(call, error);
    } else {
      await run(call, tool, await reviews.get(call)?.());
    }
  };

  const changesWorld = (call: ToolCall): boolean => {
    const tool = toolMap.get(call.name);
    return tool !== undefined && !isReadOnly(tool);
  };
  let rest = state.pendingToolCalls;
  while (rest.length > 0) {
    const [call] = rest;
    const tool = toolMap.get(call!.name);
    if (tool && effectOf(tool) === "external" && !call!.argumentsError) {
      // A slow answer from outside must not keep the others waiting.
      const review = reviews.get(call!);
      const decision = review && (isReadOnly(tool) ? await review() : await exclusive(review));
      await run(call!, tool, decision);
      rest = rest.slice(1);
      continue;
    }
    const next = rest.findIndex(({ name }) => {
      const other = toolMap.get(name);
      return other !== undefined && effectOf(other) === "external";
    });
    const together = next > 0 ? rest.slice(0, next) : next === 0 ? rest.slice(0, 1) : rest;
    const runAll = async (): Promise<void> => {
      for (const one of together) await runCall(one);
    };
    await (together.some(changesWorld) ? exclusive(runAll) : runAll());
    rest = rest.slice(together.length);
  }

  return { messages, toolResults: results, invalidToolCalls, pendingToolCalls: [] };
}

/** Compiled once: it holds nothing of the agents that use it, also at the same time. */
const graph = new StateGraph(AgentStateAnnotation)
  .addNode("think", think)
  .addNode("execute_tool", executeTool)
  .addEdge(START, "think")
  .addConditionalEdges("think", shouldContinue)
  .addEdge("execute_tool", "think")
  .compile();

/** Asks the model, runs the tools it calls and asks again, up to `maxIterations` times. */
export async function runAgentTurn(turn: AgentTurn): Promise<AgentTurnResult> {
  if (turn.tools.length === 0 && turn.maxIterations > 0) {
    // Nothing to loop on: one request, one answer.
    const { content } = await turn.llm.chat(turn.messages);
    return { messages: [...turn.messages, { role: "assistant", content }], toolResults: [], invalidToolCalls: [] };
  }
  return graph.invoke({ messages: turn.messages }, { configurable: { turn } });
}
