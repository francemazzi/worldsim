/** The present in the world, to measure how old a memory is. */
export interface SimulatedNow {
  tick: number;
  tickMinutes: number;
}

export interface ConsolidationConfig {
  /** Days on the computer's clock, or days of the world when `tickMinutes` is set. */
  retentionDays: number;
  importanceThreshold: number;
  batchSize: number;
  scoringStrategy: "llm" | "heuristic" | "hybrid";
  generateSummaries: boolean;
}

export interface ConsolidationResult {
  agentId: string;
  processed: number;
  promoted: number;
  summarized: number;
  deleted: number;
  duration: number;
}

export interface ImportanceScore {
  memoryId: string;
  score: number;
  reasoning?: string;
}
