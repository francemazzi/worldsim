import type OpenAI from "openai";
import { estimateRequestTokens } from "./estimateTokens.js";
import { createOpenAIClient } from "./openAIClient.js";
import { ProviderRequests } from "./ProviderRequests.js";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { AgentMessage } from "../types/AgentTypes.js";
import type { AgentTool } from "../types/PluginTypes.js";
import type { LLMConfig } from "../types/WorldTypes.js";
import type { LLMAdapter, LLMResponse, ChatOptions, ToolCall } from "./LLMAdapter.js";

function totalTokens({ usage }: OpenAI.ChatCompletion): number | undefined {
  return usage ? usage.prompt_tokens + (usage.completion_tokens ?? 0) : undefined;
}

function parseToolArguments(raw: string): Pick<ToolCall, "arguments" | "argumentsError"> {
  // Some providers send an empty string for a tool without parameters.
  if (raw.trim() === "") return { arguments: {} };
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      return { arguments: value as Record<string, unknown> };
    }
    return { arguments: {}, argumentsError: "tool arguments are not a JSON object" };
  } catch {
    return { arguments: {}, argumentsError: "tool arguments are not valid JSON" };
  }
}

export class OpenAICompatAdapter implements LLMAdapter {
  // Runtime-private: the client holds the API key, which must not show up when the adapter is logged.
  readonly #client: OpenAI;
  private defaultModel: string;
  private defaultTemperature: number | undefined;
  private defaultMaxTokens: number | undefined;
  private readonly requests: ProviderRequests;

  constructor(config: LLMConfig, client: OpenAI = createOpenAIClient(config)) {
    this.#client = client;
    this.defaultModel = config.model;
    this.defaultTemperature = config.temperature;
    this.defaultMaxTokens = config.maxTokens;
    this.requests = new ProviderRequests(config);
  }

  async chat(
    messages: AgentMessage[],
    options?: ChatOptions,
  ): Promise<LLMResponse> {
    const response = await this.requests.send(this.estimate(messages, [], options), () => this.#client.chat.completions.create({
      model: options?.model ?? this.defaultModel,
      messages: this.convertMessages(messages),
      temperature: (options?.temperature ?? this.defaultTemperature) ?? null,
      max_tokens: (options?.maxTokens ?? this.defaultMaxTokens) ?? null,
    }), totalTokens);

    const choice = response.choices[0];
    return {
      content: choice?.message?.content ?? "",
      usage: response.usage
        ? {
            inputTokens: response.usage.prompt_tokens,
            outputTokens: response.usage.completion_tokens ?? 0,
          }
        : undefined,
    };
  }

  async chatWithTools(
    messages: AgentMessage[],
    tools: AgentTool[],
    options?: ChatOptions,
  ): Promise<LLMResponse> {
    const openaiTools = tools.map((t) => ({
      type: "function" as const,
      function: {
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
      },
    }));

    const response = await this.requests.send(this.estimate(messages, tools, options), () => this.#client.chat.completions.create({
      model: options?.model ?? this.defaultModel,
      messages: this.convertMessages(messages),
      tools: openaiTools,
      temperature: (options?.temperature ?? this.defaultTemperature) ?? null,
      max_tokens: (options?.maxTokens ?? this.defaultMaxTokens) ?? null,
    }), totalTokens);

    const choice = response.choices[0];
    const toolCalls: ToolCall[] | undefined =
      choice?.message?.tool_calls
        ?.filter((tc) => tc.type === "function")
        .map((tc) => ({
          id: tc.id,
          name: tc.function.name,
          ...parseToolArguments(tc.function.arguments),
        }));

    return {
      content: choice?.message?.content ?? "",
      toolCalls: toolCalls?.length ? toolCalls : undefined,
      usage: response.usage
        ? {
            inputTokens: response.usage.prompt_tokens,
            outputTokens: response.usage.completion_tokens ?? 0,
          }
        : undefined,
    };
  }

  async *chatStream(
    messages: AgentMessage[],
    options?: ChatOptions,
  ): AsyncIterable<string> {
    const { result: stream, release } = await this.requests.open(this.estimate(messages, [], options), () => this.#client.chat.completions.create({
      model: options?.model ?? this.defaultModel,
      messages: this.convertMessages(messages),
      temperature: (options?.temperature ?? this.defaultTemperature) ?? null,
      max_tokens: (options?.maxTokens ?? this.defaultMaxTokens) ?? null,
      stream: true,
    }));

    try {
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content;
        if (delta) yield delta;
      }
    } finally {
      release();
    }
  }

  private estimate(messages: AgentMessage[], tools: AgentTool[], options: ChatOptions | undefined): number {
    return estimateRequestTokens(messages, tools, options?.maxTokens ?? this.defaultMaxTokens);
  }

  private convertMessages(
    messages: AgentMessage[],
  ): ChatCompletionMessageParam[] {
    return messages.map((m) => {
      if (m.role === "tool") {
        return {
          role: "tool" as const,
          content: m.content,
          tool_call_id: m.toolCallId ?? "",
        };
      }
      if (m.role === "assistant" && m.toolCalls?.length) {
        return {
          role: "assistant" as const,
          content: m.content,
          tool_calls: m.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function" as const,
            function: {
              name: tc.name,
              arguments: tc.arguments,
            },
          })),
        };
      }
      return {
        role: m.role as "system" | "user" | "assistant",
        content: m.content,
      };
    });
  }
}
