import { createHash } from "node:crypto";
import type OpenAI from "openai";
import type { LLMConfig } from "../types/WorldTypes.js";
import type { AgentConfig } from "../types/AgentTypes.js";
import type { LLMAdapter } from "./LLMAdapter.js";
import { OpenAICompatAdapter } from "./OpenAICompatAdapter.js";
import { createOpenAIClient } from "./openAIClient.js";
import { QueuedLLMAdapter } from "./ProviderQueue.js";
import { ResponseCache } from "./ResponseCache.js";

/** Builds the adapter for one resolved LLM configuration. */
export type LLMAdapterFactory = (config: LLMConfig) => LLMAdapter;

/** Adapters with settings of their own over one HTTP client per endpoint and credential. */
function openAICompatFactory(): LLMAdapterFactory {
  const clients = new Map<string, OpenAI>();
  return (config) => {
    const key = fingerprint([config.baseURL, config.apiKey, config.headers]);
    let client = clients.get(key);
    if (!client) {
      client = createOpenAIClient(config);
      clients.set(key, client);
    }
    return new OpenAICompatAdapter(config, client);
  };
}

/** A hash, so that no credential ends up in a key. */
function fingerprint(values: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

function configFingerprint(config: LLMConfig): string {
  return fingerprint([
    config.baseURL,
    config.apiKey,
    config.headers,
    config.model,
    config.temperature,
    config.maxTokens,
    config.maxRetries,
    config.retryInitialDelayMs,
    config.retryMaxDelayMs,
    config.retryBackoffFactor,
    config.queue?.id,
  ]);
}

/**
 * Manages a pool of LLM adapters. Agents whose resolved settings are all equal
 * share an adapter; with any difference each one gets its own.
 */
export class LLMAdapterPool {
  // Runtime-private: they hold credentials, which must not show up when the pool is logged.
  readonly #worldConfig: LLMConfig;
  readonly #lightConfig: LLMConfig | undefined;
  private readonly createAdapter: LLMAdapterFactory;
  private pool: Map<string, LLMAdapter> = new Map();
  private cacheEnabled: boolean;
  private cacheTtl: number;
  private caches: ResponseCache[] = [];

  constructor(
    worldConfig: LLMConfig,
    lightConfig?: LLMConfig,
    cacheEnabled = false,
    cacheTtl = 5,
    factory?: LLMAdapterFactory,
  ) {
    this.#worldConfig = worldConfig;
    this.#lightConfig = lightConfig;
    this.cacheEnabled = cacheEnabled;
    this.cacheTtl = cacheTtl;
    // The default adapter queues each attempt by itself.
    this.createAdapter = factory
      ? (config) => {
          const adapter = factory(config);
          return config.queue ? new QueuedLLMAdapter(adapter, config.queue) : adapter;
        }
      : openAICompatFactory();
  }

  /**
   * Updates the current tick on all response caches.
   * Call at the start of each tick to enable TTL-based expiry.
   */
  setTick(tick: number): void {
    for (const cache of this.caches) {
      cache.setTick(tick);
    }
  }

  /**
   * Returns an LLM adapter for the given agent config.
   * Resolution order: agent.llm override > llmTier-based config > world config.
   * An agent's own headers replace the world's, which only go to the world's endpoint.
   */
  getAdapter(agentConfig: AgentConfig): LLMAdapter {
    const resolved = this.resolveConfig(agentConfig);
    const cacheKey = this.cacheEnabled
      ? `cached:${configFingerprint(resolved)}`
      : configFingerprint(resolved);

    const existing = this.pool.get(cacheKey);
    if (existing) return existing;

    const rawAdapter = this.createAdapter(resolved);

    if (this.cacheEnabled) {
      const cached = new ResponseCache(rawAdapter, 500, this.cacheTtl);
      this.caches.push(cached);
      this.pool.set(cacheKey, cached);
      return cached;
    }

    this.pool.set(cacheKey, rawAdapter);
    return rawAdapter;
  }

  /** What an agent uses when a call does not choose otherwise. */
  getDefaults(agentConfig: AgentConfig): Pick<LLMConfig, "model" | "maxTokens"> {
    const { model, maxTokens } = this.resolveConfig(agentConfig);
    return { model, maxTokens };
  }

  /**
   * Returns the world-level adapter (used for non-agent operations).
   */
  getWorldAdapter(): LLMAdapter {
    const key = configFingerprint(this.#worldConfig);
    const existing = this.pool.get(key);
    if (existing) return existing;

    const adapter = this.createAdapter(this.#worldConfig);
    this.pool.set(key, adapter);
    return adapter;
  }

  private resolveConfig(agentConfig: AgentConfig): LLMConfig {
    // Explicit per-agent llm config takes precedence
    const agentLlm = agentConfig.llm;
    if (agentLlm) {
      return {
        baseURL: agentLlm.baseURL ?? this.#worldConfig.baseURL,
        apiKey: agentLlm.apiKey ?? this.#worldConfig.apiKey,
        model: agentLlm.model ?? this.#worldConfig.model,
        temperature: agentLlm.temperature ?? this.#worldConfig.temperature,
        maxTokens: agentLlm.maxTokens ?? this.#worldConfig.maxTokens,
        maxRetries: agentLlm.maxRetries ?? this.#worldConfig.maxRetries,
        retryInitialDelayMs: agentLlm.retryInitialDelayMs ?? this.#worldConfig.retryInitialDelayMs,
        retryMaxDelayMs: agentLlm.retryMaxDelayMs ?? this.#worldConfig.retryMaxDelayMs,
        retryBackoffFactor: agentLlm.retryBackoffFactor ?? this.#worldConfig.retryBackoffFactor,
        headers: agentLlm.headers
          ?? (agentLlm.baseURL == null || agentLlm.baseURL === this.#worldConfig.baseURL
            ? this.#worldConfig.headers
            : undefined),
        queue: agentLlm.queue
          ?? (agentLlm.baseURL == null || agentLlm.baseURL === this.#worldConfig.baseURL
            ? this.#worldConfig.queue
            : undefined),
      };
    }

    // llmTier: "light" uses the light config if available
    if (agentConfig.llmTier === "light" && this.#lightConfig) {
      return this.#lightConfig;
    }

    return this.#worldConfig;
  }

  clear(): void {
    this.pool.clear();
  }
}
