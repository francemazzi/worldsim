import type { LLMAdapter, ChatOptions, LLMResponse } from "./LLMAdapter.js";
import type { AgentMessage } from "../types/AgentTypes.js";
import type { AgentTool } from "../types/PluginTypes.js";
import type { TokenBudgetTracker } from "../scheduling/TokenBudgetTracker.js";
import type { RunJournal } from "../journal/RunJournal.js";
import type { ModelRequest, RunReplay } from "../journal/RunReplay.js";
import type { TokenBudget } from "../types/ScheduleTypes.js";
import { estimateRequestTokens } from "./estimateTokens.js";

/** What applies to a request when its options do not say otherwise. */
export interface TrackedRequest {
  model?: string | undefined;
  maxTokens?: number | undefined;
  budget?: TokenBudget | undefined;
  /** Writes each request and its answer. */
  journal?: RunJournal | undefined;
  /** Answers in place of the model while the world repeats a recorded run. */
  replay?: RunReplay | undefined;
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
    const { budget, model, maxTokens, journal, replay } = this.request;
    const reservation = budget && this.tracker.reserve(
      this.agentId,
      budget,
      estimateRequestTokens(messages, tools),
      options?.maxTokens ?? maxTokens,
    );
    const limit = reservation?.maxAnswerTokens;
    const startedAt = Date.now();
    const asked = {
      model: options?.model ?? model,
      temperature: options?.temperature,
      maxTokens: limit ?? options?.maxTokens ?? maxTokens,
      tools: tools.map(({ name }) => name),
    };
    let durationMs: number | undefined;
    const request = async (): Promise<LLMResponse> => {
      if (!replay?.active) return call(limit === undefined ? options : { ...options, maxTokens: limit });
      const recorded = replay.answer(this.agentId, { ...asked, messages } satisfies ModelRequest);
      durationMs = recorded.durationMs;
      return recorded.response;
    };
    const record = (facts: Record<string, unknown>, content: Record<string, unknown>): void => {
      journal?.recordTools(tools);
      journal?.record("model:call", {
        subject: this.agentId,
        facts: {
          ...asked,
          durationMs: durationMs ?? Date.now() - startedAt,
          ...facts,
        },
        content: { messages, ...content },
      });
    };
    try {
      const response = await request();
      this.tracker.record(this.agentId, response.usage, durationMs ?? Date.now() - startedAt, {
        model: options?.model ?? model,
        cached: response.cached,
        estimatedTokens: reservation?.tokens,
      });
      const { usage, cached = false, ...answer } = response;
      record({ failed: false, cached, usage }, { answer });
      return response;
    } catch (error) {
      record({ failed: true }, { error: error instanceof Error ? error.message : String(error) });
      throw error;
    } finally {
      reservation?.release();
    }
  }
}
