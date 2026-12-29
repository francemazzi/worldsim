import { createRecordId, worldNow } from "../engine/worldScope.js";
import type { Locale } from "../types/LocaleTypes.js";
import type { MemoryStore, MemoryEntry } from "../types/MemoryTypes.js";
import type { VectorStore } from "../types/VectorTypes.js";
import type { EmbeddingAdapter } from "../types/VectorTypes.js";
import type {
  PersistenceStore,
  ConsolidatedKnowledge,
} from "../types/PersistenceTypes.js";
import type { GraphStore } from "../types/GraphTypes.js";
import type { AgentInternalState } from "../types/AgentTypes.js";
import type {
  ConsolidationConfig,
  ConsolidationResult,
  SimulatedNow,
} from "../types/ConsolidationTypes.js";
import type { LLMAdapter } from "../llm/LLMAdapter.js";
import { EmbeddingManager } from "./EmbeddingManager.js";
import { MemoryConsolidator } from "./MemoryConsolidator.js";

export interface RecallOptions {
  agentId: string;
  recentLimit?: number;
  semanticQuery?: string;
  semanticTopK?: number;
  /** Knowledge is stored per world: without this none is loaded. */
  worldId?: string;
  includeKnowledge?: boolean;
}

export interface RecallResult {
  memories: MemoryEntry[];
  knowledge: ConsolidatedKnowledge[];
}

/**
 * Outcome of a write. `primary` errors mean that a memory was not saved in the
 * memory or persistence store. `projection` errors only leave it out of
 * semantic search. A slow write is not an error.
 */
export interface MemoryWriteResult {
  primary: unknown[];
  projection: unknown[];
}

export class BrainMemory {
  private memoryStore: MemoryStore;
  private vectorStore?: VectorStore | undefined;
  private persistenceStore?: PersistenceStore | undefined;
  private graphStore?: GraphStore | undefined;
  private embeddingManager?: EmbeddingManager | undefined;
  private consolidator?: MemoryConsolidator | undefined;

  constructor(options: {
    memoryStore: MemoryStore;
    vectorStore?: VectorStore | undefined;
    persistenceStore?: PersistenceStore | undefined;
    embeddingAdapter?: EmbeddingAdapter | undefined;
    graphStore?: GraphStore | undefined;
    llm?: LLMAdapter | undefined;
    consolidation?: Partial<ConsolidationConfig> | undefined;
    /** The language in which memories are consolidated. Default "en". */
    locale?: Locale | undefined;
  }) {
    this.memoryStore = options.memoryStore;
    this.vectorStore = options.vectorStore;
    this.persistenceStore = options.persistenceStore;
    this.graphStore = options.graphStore;

    if (options.embeddingAdapter) {
      this.embeddingManager = new EmbeddingManager(options.embeddingAdapter);
    }

    if (options.persistenceStore) {
      this.consolidator = new MemoryConsolidator({
        memoryStore: options.memoryStore,
        persistenceStore: options.persistenceStore,
        vectorStore: options.vectorStore,
        llm: options.llm,
        config: options.consolidation,
        locale: options.locale,
      });
    }
  }

  async save(entry: MemoryEntry, worldId: string): Promise<MemoryWriteResult> {
    return this.saveBatch([entry], worldId);
  }

  async saveBatch(entries: MemoryEntry[], worldId: string): Promise<MemoryWriteResult> {
    const [primary, projection] = await Promise.all([
      Promise.allSettled([
        this.memoryStore.saveBatch(entries),
        this.persistenceStore?.saveMemoryEntries(entries.map((e) => ({ ...e, worldId }))),
      ]),
      Promise.allSettled([this.projectToVectors(entries)]),
    ]);
    return { primary: errorsOf(primary), projection: errorsOf(projection) };
  }

  private async projectToVectors(entries: MemoryEntry[]): Promise<void> {
    if (!this.vectorStore || !this.embeddingManager) return;
    const embeddings = await this.embeddingManager.embedEntries(entries);
    await this.vectorStore.upsertBatch(
      entries.map((e, i) => ({
        id: e.id,
        agentId: e.agentId,
        content: e.content,
        embedding: embeddings[i]!,
        ...(e.metadata ? { metadata: e.metadata } : {}),
        timestamp: e.timestamp,
        memoryEntryId: e.id,
      })),
    );
  }

  async recall(options: RecallOptions): Promise<RecallResult> {
    const {
      agentId,
      worldId,
      recentLimit = 20,
      semanticQuery,
      semanticTopK = 5,
      includeKnowledge = true,
    } = options;

    const ops: {
      recent: Promise<MemoryEntry[]>;
      semantic: Promise<MemoryEntry[]>;
      knowledge: Promise<ConsolidatedKnowledge[]>;
    } = {
      recent: this.memoryStore.getRecent(agentId, recentLimit),
      semantic: Promise.resolve([]),
      knowledge: Promise.resolve([]),
    };

    if (
      semanticQuery &&
      semanticTopK > 0 &&
      this.vectorStore &&
      this.embeddingManager
    ) {
      ops.semantic = (async () => {
        const embedding =
          await this.embeddingManager!.embedText(semanticQuery);
        const results = await this.vectorStore!.search({
          agentId,
          embedding,
          topK: semanticTopK,
          minScore: 0.3,
        });
        return results.map((r) => ({
          id: r.entry.memoryEntryId ?? r.entry.id,
          agentId: r.entry.agentId,
          tick: 0,
          type: "observation" as const,
          content: r.entry.content,
          metadata: { ...r.entry.metadata, similarityScore: r.score },
          timestamp: r.entry.timestamp,
          importance: r.score,
        }));
      })();
    }

    if (includeKnowledge && worldId != null && this.persistenceStore) {
      ops.knowledge = this.persistenceStore.getKnowledge(agentId, worldId);
    }

    const [recentMemories, semanticMemories, knowledge] = await Promise.all([
      ops.recent,
      ops.semantic,
      ops.knowledge,
    ]);

    // Deduplicate: recent takes priority, then semantic
    const seen = new Set<string>();
    const merged: MemoryEntry[] = [];

    for (const m of recentMemories) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        merged.push(m);
      }
    }
    for (const m of semanticMemories) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        merged.push(m);
      }
    }

    return { memories: merged, knowledge };
  }

  /** `recall` with a world id, which is what loads knowledge. */
  async recallWithWorld(
    options: RecallOptions & { worldId: string },
  ): Promise<RecallResult> {
    return this.recall(options);
  }

  /** With `now`, memories get old in the time of the world, not of the computer. */
  async consolidate(
    agentId: string,
    worldId: string,
    now?: SimulatedNow,
  ): Promise<ConsolidationResult> {
    if (!this.consolidator) {
      return {
        agentId,
        processed: 0,
        promoted: 0,
        summarized: 0,
        deleted: 0,
        duration: 0,
      };
    }
    return this.consolidator.consolidate(agentId, worldId, now);
  }

  async getKnowledge(
    agentId: string,
    worldId: string,
  ): Promise<ConsolidatedKnowledge[]> {
    if (!this.persistenceStore) return [];
    return this.persistenceStore.getKnowledge(agentId, worldId);
  }

  async snapshotState(
    agentId: string,
    worldId: string,
    tick: number,
    state: AgentInternalState,
  ): Promise<void> {
    if (!this.persistenceStore) return;
    await this.persistenceStore.saveStateSnapshot({
      id: createRecordId("state"),
      agentId,
      worldId,
      tick,
      state,
      timestamp: worldNow(),
    });
  }

  async restoreState(
    agentId: string,
    worldId: string,
  ): Promise<AgentInternalState | null> {
    if (!this.persistenceStore) return null;
    const snapshot = await this.persistenceStore.getLatestState(
      agentId,
      worldId,
    );
    return snapshot?.state ?? null;
  }
}

function errorsOf(results: PromiseSettledResult<unknown>[]): unknown[] {
  return results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
}
