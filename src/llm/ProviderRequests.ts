import type { LLMConfig } from "../types/WorldTypes.js";
import { isConnectionError } from "./openAIClient.js";
import type { ReleaseRequest } from "./ProviderQueue.js";

const TRANSIENT_STATUS_CODES = new Set([408, 409, 429, 500, 502, 503, 504]);

interface RetryConfig {
  maxRetries: number;
  initialDelayMs: number;
  maxDelayMs: number;
  backoffFactor: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Sends requests to a provider: each attempt takes its place in the queue, and waits outside it. */
export class ProviderRequests {
  private readonly queue: LLMConfig["queue"];
  private readonly retry: RetryConfig;

  constructor(
    config: Pick<
      LLMConfig,
      "queue" | "maxRetries" | "retryInitialDelayMs" | "retryMaxDelayMs" | "retryBackoffFactor"
    >,
  ) {
    this.queue = config.queue;
    this.retry = {
      maxRetries: config.maxRetries ?? 3,
      initialDelayMs: config.retryInitialDelayMs ?? 500,
      maxDelayMs: config.retryMaxDelayMs ?? 8_000,
      backoffFactor: config.retryBackoffFactor ?? 2,
    };
  }

  async send<T>(
    estimatedTokens: number,
    request: () => Promise<T>,
    usedTokens: (result: T) => number | undefined,
  ): Promise<T> {
    const { result, release } = await this.open(estimatedTokens, request);
    release(usedTokens(result));
    return result;
  }

  /** For an answer that arrives in parts: the request is over when `release` is called. */
  async open<T>(
    estimatedTokens: number,
    request: () => Promise<T>,
  ): Promise<{ result: T; release: ReleaseRequest }> {
    for (let attempt = 0; ; attempt++) {
      const release: ReleaseRequest = (await this.queue?.acquire(estimatedTokens)) ?? (() => undefined);
      try {
        return { result: await request(), release };
      } catch (err) {
        release(0);
        if (!this.shouldRetry(err, attempt)) throw err;
        await sleep(this.getRetryDelayMs(err, attempt));
      }
    }
  }

  private shouldRetry(err: unknown, attempt: number): boolean {
    if (attempt >= this.retry.maxRetries) return false;

    const status = this.getStatusCode(err);
    return status !== undefined
      ? TRANSIENT_STATUS_CODES.has(status)
      : isConnectionError(err);
  }

  private getRetryDelayMs(err: unknown, attempt: number): number {
    const retryAfterMs = this.getRetryAfterMs(err);
    if (retryAfterMs !== undefined) {
      return Math.min(retryAfterMs, this.retry.maxDelayMs);
    }

    const exponentialDelay = this.retry.initialDelayMs
      * (this.retry.backoffFactor ** attempt);
    const jitter = Math.random() * Math.min(100, exponentialDelay * 0.2);
    return Math.min(exponentialDelay + jitter, this.retry.maxDelayMs);
  }

  private getStatusCode(err: unknown): number | undefined {
    if (!err || typeof err !== "object") return undefined;

    const maybeStatus = (err as { status?: unknown; statusCode?: unknown }).status
      ?? (err as { status?: unknown; statusCode?: unknown }).statusCode;
    return typeof maybeStatus === "number" ? maybeStatus : undefined;
  }

  private getRetryAfterMs(err: unknown): number | undefined {
    if (!err || typeof err !== "object") return undefined;

    const headers = (err as { headers?: unknown }).headers;
    const retryAfter = this.readHeader(headers, "retry-after");
    if (!retryAfter) return undefined;

    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(0, seconds * 1_000);

    const dateMs = Date.parse(retryAfter);
    if (Number.isNaN(dateMs)) return undefined;

    return Math.max(0, dateMs - Date.now());
  }

  private readHeader(headers: unknown, name: string): string | undefined {
    if (!headers || typeof headers !== "object") return undefined;

    if ("get" in headers && typeof headers.get === "function") {
      const value = headers.get(name);
      return typeof value === "string" ? value : undefined;
    }

    const record = headers as Record<string, unknown>;
    const value = record[name] ?? record[name.toLowerCase()];
    return typeof value === "string" ? value : undefined;
  }
}
