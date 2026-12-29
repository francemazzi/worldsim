/** One answer of a local Ollama, with the reasoning of the model and what kind of answer it is. */
import { OpenAICompatAdapter } from "../../src/llm/OpenAICompatAdapter.js";
import { createOpenAIClient } from "../../src/llm/openAIClient.js";
import type { LLMAdapter, LLMResponse } from "../../src/llm/LLMAdapter.js";

type Request = Parameters<LLMAdapter["chatWithTools"]>;
export type Messages = Request[0];
export type Tools = Request[1];

export interface Answer {
  /**
   * `cut` reached the limit before a word or a call. `broken` is a call that Ollama cannot read.
   * `text` names a tool, or has only its arguments.
   */
  result: "called" | "text" | "other" | "empty" | "cut" | "broken";
  calls: { name: string; args: unknown }[];
  content: string;
  outputTokens: number;
  reasoning: string;
}

/** Without `offered`, the model gets no tools. `tools` are the names to look for in the text. */
export type Ask = (messages: Messages, tools: Tools, maxTokens: number, offered?: boolean) => Promise<Answer>;

export function localModel(model: string): Ask {
  // The adapter does not return the reasoning, and it often says why.
  let reasoning = "";
  const config = { baseURL: "http://localhost:11434/v1", apiKey: "ollama", model, maxRetries: 0 };
  const client = createOpenAIClient(config);
  const { completions } = client.chat;
  const create = completions.create.bind(completions) as (...args: unknown[]) => Promise<{ choices: { message: { reasoning?: string } }[] }>;
  completions.create = (async (...args: unknown[]) => {
    const response = await create(...args);
    reasoning = response.choices[0]?.message.reasoning ?? "";
    return response;
  }) as unknown as typeof completions.create;
  const llm = new OpenAICompatAdapter(config, client);

  return async (messages, tools, maxTokens, offered = true) => {
    reasoning = "";
    let answer: LLMResponse;
    try {
      answer = await (offered ? llm.chatWithTools(messages, tools, { maxTokens }) : llm.chat(messages, { maxTokens }));
    } catch (error) {
      // The model began a call that Ollama cannot read. It is an answer, so leaving it out would change the counts.
      if (!(error instanceof Error && error.message.includes("error parsing tool call"))) throw error;
      return { result: "broken", calls: [], content: error.message, outputTokens: 0, reasoning };
    }
    const { content, toolCalls, usage } = answer;
    const calls = toolCalls?.map(({ name, arguments: args }) => ({ name, args })) ?? [];
    const outputTokens = usage?.outputTokens ?? 0;
    const named = tools.some(({ name }) => content.includes(name)) || /^\s*\{\s*"(?:order|euros)"/.test(content);
    const result = calls.length > 0 ? "called" : !content.trim() ? (outputTokens >= maxTokens ? "cut" : "empty") : named ? "text" : "other";
    return { result, calls, content, outputTokens, reasoning };
  };
}
