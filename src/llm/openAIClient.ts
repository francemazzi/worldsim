import OpenAI from "openai";
import type { LLMConfig } from "../types/WorldTypes.js";

/** The adapter does the retries, so that `maxRetries` is the only limit. */
export function createOpenAIClient(config: Pick<LLMConfig, "baseURL" | "apiKey" | "headers">): OpenAI {
  return new OpenAI({
    baseURL: config.baseURL,
    apiKey: config.apiKey,
    maxRetries: 0,
    ...(config.headers ? { defaultHeaders: config.headers } : {}),
  });
}

/** No answer from the provider: refused, dropped or timed out. */
export function isConnectionError(err: unknown): boolean {
  return err instanceof OpenAI.APIConnectionError;
}
