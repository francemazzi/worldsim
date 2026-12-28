import type { EmbeddingAdapter } from "../types/VectorTypes.js";
import type { RunJournal } from "./RunJournal.js";
import { encodeVector, type RunReplay } from "./RunReplay.js";

/** Writes embeddings in the journal, and takes them from there while a run is repeated. */
export class RecordedEmbeddings implements EmbeddingAdapter {
  constructor(
    private readonly inner: EmbeddingAdapter,
    private readonly journal: RunJournal,
    private readonly replay?: RunReplay | undefined,
  ) {}

  get dimensions(): number {
    return this.inner.dimensions;
  }

  async embed(text: string): Promise<number[]> {
    return this.record(text, this.replay?.active ? this.replay.embedding(text) : await this.inner.embed(text));
  }

  async embedBatch(texts: string[]): Promise<number[][]> {
    const vectors = this.replay?.active
      ? texts.map((text) => this.replay!.embedding(text))
      : await this.inner.embedBatch(texts);
    return vectors.map((vector, i) => this.record(texts[i]!, vector));
  }

  /** The run uses the numbers as they are written, so that repeating it finds the same memories. */
  private record(text: string, vector: number[]): number[] {
    const written = Float32Array.from(vector);
    this.journal.record("embedding", { content: { text, vector: encodeVector(written) } });
    return [...written];
  }
}
