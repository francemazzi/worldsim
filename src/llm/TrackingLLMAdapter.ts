import type { LLMAdapter, ChatOptions, LLMResponse } from "./LLMAdapter.js";
import type { AgentMessage } from "../types/AgentTypes.js";
import type { AgentTool } from "../types/PluginTypes.js";
import type { TokenBudgetTracker } from "../scheduling/TokenBudgetTracker.js";

/** Records what each request of one agent used. It goes outside the cache, to count its hits. */
export class TrackingLLMAdapter implements LLMAdapter {
  constructor(
    private inner: LLMAdapter,
    private agentId: string,
    private tracker: TokenBudgetTracker,
    private model?: string,
  ) {}

  chat(messages: AgentMessage[], options?: ChatOptions): Promise<LLMResponse> {
    return this.track(options, () => this.inner.chat(messages, options));
  }

  chatWithTools(
    messages: AgentMessage[],
    tools: AgentTool[],
    options?: ChatOptions,
  ): Promise<LLMResponse> {
    return this.track(options, () => this.inner.chatWithTools(messages, tools, options));
  }

  private async track(
    options: ChatOptions | undefined,
    call: () => Promise<LLMResponse>,
  ): Promise<LLMResponse> {
    const startedAt = Date.now();
    const response = await call();
    this.tracker.record(this.agentId, response.usage, Date.now() - startedAt, {
      model: options?.model ?? this.model,
      cached: response.cached,
    });
    return response;
  }
}
