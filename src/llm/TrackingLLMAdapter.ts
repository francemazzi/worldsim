import type { LLMAdapter, ChatOptions, LLMResponse } from "./LLMAdapter.js";
import type { AgentMessage } from "../types/AgentTypes.js";
import type { AgentTool } from "../types/PluginTypes.js";
import type { TokenBudgetTracker } from "../scheduling/TokenBudgetTracker.js";
import type { TokenBudget } from "../types/ScheduleTypes.js";
import { estimateRequestTokens } from "./estimateTokens.js";

/** What applies to a request when its options do not say otherwise. */
export interface TrackedRequest {
  model?: string | undefined;
  maxTokens?: number | undefined;
  budget?: TokenBudget | undefined;
}

/**
 * Records what each request of one agent used, and refuses the ones that do not
 * fit in its budget. It goes outside the cache, to count its hits.
 */
export class TrackingLLMAdapter implements LLMAdapter {
  constructor(
    private inner: LLMAdapter,
    private agentId: string,
    private tracker: TokenBudgetTracker,
    private request: TrackedRequest = {},
  ) {}

  chat(messages: AgentMessage[], options?: ChatOptions): Promise<LLMResponse> {
    return this.track(messages, [], options, (limited) => this.inner.chat(messages, limited));
  }

  chatWithTools(
    messages: AgentMessage[],
    tools: AgentTool[],
    options?: ChatOptions,
  ): Promise<LLMResponse> {
    return this.track(messages, tools, options, (limited) => this.inner.chatWithTools(messages, tools, limited));
  }

  private async track(
    messages: AgentMessage[],
    tools: AgentTool[],
    options: ChatOptions | undefined,
    call: (options: ChatOptions | undefined) => Promise<LLMResponse>,
  ): Promise<LLMResponse> {
    const { budget, model, maxTokens } = this.request;
    const reservation = budget && this.tracker.reserve(
      this.agentId,
      budget,
      estimateRequestTokens(messages, tools),
      options?.maxTokens ?? maxTokens,
    );
    const limit = reservation?.maxAnswerTokens;
    try {
      const startedAt = Date.now();
      const response = await call(limit === undefined ? options : { ...options, maxTokens: limit });
      this.tracker.record(this.agentId, response.usage, Date.now() - startedAt, {
        model: options?.model ?? model,
        cached: response.cached,
        estimatedTokens: reservation?.tokens,
      });
      return response;
    } finally {
      reservation?.release();
    }
  }
}
