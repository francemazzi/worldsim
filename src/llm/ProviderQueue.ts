import { assertLimit } from "../scheduling/assertLimit.js";
import type { AgentMessage } from "../types/AgentTypes.js";
import type { AgentTool } from "../types/PluginTypes.js";
import { estimateRequestTokens } from "./estimateTokens.js";
import type { ChatOptions, LLMAdapter, LLMResponse } from "./LLMAdapter.js";

const MINUTE_MS = 60_000;
let lastId = 0;

export interface ProviderQueueOptions {
  /** Requests waiting for an answer at the same time. Default: no limit. */
  maxConcurrentRequests?: number | undefined;
  /**
   * Tokens in any 60 seconds. A request counts with an estimate until its usage
   * is known. One larger than the limit goes alone. Default: no limit.
   */
  maxTokensPerMinute?: number | undefined;
}

/** Ends a request. Without the tokens it used, its estimate stays counted. */
export type ReleaseRequest = (usedTokens?: number) => void;

interface Waiting {
  tokens: number;
  start: (release: ReleaseRequest) => void;
}

/**
 * The limits of one provider, in order of arrival. Everything that calls the
 * provider shares them by sharing the queue: set it as `llm.queue` and give it to
 * the embedding adapter. Use one queue for each provider.
 */
export class ProviderQueue {
  readonly id = ++lastId;
  private readonly maxRequests: number;
  private readonly maxTokens: number;
  private readonly waiting: Waiting[] = [];
  private spent: Array<{ at: number; tokens: number }> = [];
  private running = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: ProviderQueueOptions = {}) {
    this.maxRequests = options.maxConcurrentRequests ?? Infinity;
    this.maxTokens = options.maxTokensPerMinute ?? Infinity;
    assertLimit("maxConcurrentRequests", this.maxRequests);
    assertLimit("maxTokensPerMinute", this.maxTokens);
  }

  /** Resolves when the request may start. Always call the result, also after a failure. */
  acquire(estimatedTokens = 0): Promise<ReleaseRequest> {
    return new Promise((start) => {
      this.waiting.push({ tokens: estimatedTokens, start });
      this.startNext();
    });
  }

  private startNext(): void {
    while (this.waiting.length > 0 && this.running < this.maxRequests) {
      const { tokens, start } = this.waiting[0]!;
      const waitMs = this.untilAffordable(tokens);
      if (waitMs > 0) {
        this.timer ??= setTimeout(() => {
          this.timer = undefined;
          this.startNext();
        }, waitMs);
        return;
      }
      this.waiting.shift();
      this.running++;
      start(this.releaseOnce(tokens));
    }
  }

  private releaseOnce(tokens: number): ReleaseRequest {
    const entry = { at: Date.now(), tokens };
    if (this.maxTokens !== Infinity) this.spent.push(entry);
    let released = false;
    return (usedTokens) => {
      if (released) return;
      released = true;
      entry.tokens = usedTokens ?? tokens;
      this.running--;
      this.startNext();
    };
  }

  private untilAffordable(tokens: number): number {
    if (this.maxTokens === Infinity) return 0;
    const now = Date.now();
    this.spent = this.spent.filter(({ at }) => now - at < MINUTE_MS);
    let used = this.spent.reduce((sum, entry) => sum + entry.tokens, 0);
    let waitMs = 0;
    for (const entry of this.spent) {
      if (used === 0 || used + tokens <= this.maxTokens) break;
      used -= entry.tokens;
      waitMs = entry.at + MINUTE_MS - now;
    }
    return waitMs;
  }
}

/** Puts an adapter that knows nothing of the queue behind it, one call at a time. */
export class QueuedLLMAdapter implements LLMAdapter {
  chatStream?: NonNullable<LLMAdapter["chatStream"]>;

  constructor(
    private readonly inner: LLMAdapter,
    private readonly queue: ProviderQueue,
  ) {
    const stream = inner.chatStream?.bind(inner);
    if (stream) {
      this.chatStream = async function* (messages, options) {
        const release = await queue.acquire(estimateRequestTokens(messages, [], options?.maxTokens));
        try {
          yield* stream(messages, options);
        } finally {
          release();
        }
      };
    }
  }

  chat(messages: AgentMessage[], options?: ChatOptions): Promise<LLMResponse> {
    return this.send(
      estimateRequestTokens(messages, [], options?.maxTokens),
      () => this.inner.chat(messages, options),
    );
  }

  chatWithTools(messages: AgentMessage[], tools: AgentTool[], options?: ChatOptions): Promise<LLMResponse> {
    return this.send(
      estimateRequestTokens(messages, tools, options?.maxTokens),
      () => this.inner.chatWithTools(messages, tools, options),
    );
  }

  private async send(tokens: number, call: () => Promise<LLMResponse>): Promise<LLMResponse> {
    const release = await this.queue.acquire(tokens);
    let used: number | undefined;
    try {
      const response = await call();
      if (response.usage) used = response.usage.inputTokens + response.usage.outputTokens;
      return response;
    } finally {
      release(used);
    }
  }
}
