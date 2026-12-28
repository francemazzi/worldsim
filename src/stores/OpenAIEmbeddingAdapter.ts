import OpenAI from "openai";
import { estimateTextTokens } from "../llm/estimateTokens.js";
import type { ProviderQueue } from "../llm/ProviderQueue.js";
import { ProviderRequests } from "../llm/ProviderRequests.js";
import type { EmbeddingAdapter } from "../types/VectorTypes.js";

export class OpenAIEmbeddingAdapter implements EmbeddingAdapter {
  private client: OpenAI;
  private model: string;
  private readonly requests: ProviderRequests;
  readonly dimensions: number;

  constructor(options?: {
    apiKey?: string;
    model?: string;
    dimensions?: number;
    /** Shares the limits of the provider with the agents that use the same queue. */
    queue?: ProviderQueue;
  }) {
    this.client = new OpenAI({
      apiKey: options?.apiKey ?? process.env["OPENAI_API_KEY"],
      maxRetries: 0,
    });
    this.requests = new ProviderRequests({ queue: options?.queue, maxRetries: 2 });
    this.model = options?.model ?? "text-embedding-3-small";
    this.dimensions = options?.dimensions ?? 1536;
  }

  async embed(text: string): Promise<number[]> {
    const response = await this.create(text);
    return response.data[0]!.embedding;
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const response = await this.create(texts);
    return response.data
      .sort((a, b) => a.index - b.index)
      .map((d) => d.embedding);
  }

  private create(input: string | string[]): Promise<OpenAI.CreateEmbeddingResponse> {
    return this.requests.send(
      estimateTextTokens([input].flat().join("")),
      () => this.client.embeddings.create({ model: this.model, input, dimensions: this.dimensions }),
      (response) => response.usage?.total_tokens,
    );
  }
}
