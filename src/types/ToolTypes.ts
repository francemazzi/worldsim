/**
 * What a tool does:
 * - `read`: it only looks at the simulated world.
 * - `simulated-write`: it changes the simulated world.
 * - `external`: it reaches something outside the simulation, such as a service, a person or a file.
 */
export type ToolEffect = "read" | "simulated-write" | "external";

/** One external call. It is saved before the call is made, and again when the outcome is known. */
export interface ToolCallRecord {
  /** The same for the same call: world, agent, tick, tool and input. */
  key: string;
  tool: string;
  agentId: string;
  tick: number;
  /**
   * - `started`: made, or about to be. Still so after a crash, when nobody knows how it ended.
   * - `done`: it returned `result`, which can be an error the tool reported.
   * - `uncertain`: it failed or timed out, and may have taken effect.
   */
  status: "started" | "done" | "uncertain";
  result?: unknown;
  error?: string | undefined;
}

/** Remembers external calls. One that outlives the process keeps a repeated run from sending twice. */
export interface ToolLedger {
  get(key: string): Promise<ToolCallRecord | undefined>;
  /** Replaces the record with the same key. Resolves when it is safely stored. */
  save(record: ToolCallRecord): Promise<void>;
}

export interface ToolsConfig {
  /** Default: in memory, for this run only. */
  ledger?: ToolLedger | undefined;
  /**
   * `live` (default) makes external calls. `replay` makes none, and connects to no MCP server: it
   * answers from the ledger, and a call that is not there fails.
   */
  external?: "live" | "replay" | undefined;
  /** What to do at the start with tools that do not declare an effect. Default: `warn`, or `reject` in replay. */
  undeclared?: "warn" | "reject" | undefined;
}
