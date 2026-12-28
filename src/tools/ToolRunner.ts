import { createHash } from "node:crypto";
import type { RunJournal } from "../journal/RunJournal.js";
import type { AgentTool } from "../types/PluginTypes.js";
import type { ToolCallRecord, ToolsConfig } from "../types/ToolTypes.js";
import type { WorldContext } from "../types/WorldTypes.js";
import { asNumberedPart } from "../engine/worldScope.js";
import { effectOf, isReadOnly } from "./toolEffects.js";
import { InMemoryToolLedger } from "./ToolLedger.js";

type McpToolDefinition = Pick<AgentTool, "name" | "description" | "inputSchema">;

/** Runs tools. External calls go through the ledger, so that the same call is made once. */
export class ToolRunner {
  private readonly ledger;
  readonly replaying: boolean;

  constructor(
    config: ToolsConfig = {},
    private readonly log: (type: string, agentId: string, payload: unknown) => void = () => {},
    private readonly journal?: RunJournal | undefined,
  ) {
    this.ledger = config.ledger ?? new InMemoryToolLedger();
    this.replaying = config.external === "replay";
  }

  run(tool: AgentTool, input: unknown, ctx: WorldContext): Promise<unknown> {
    return asNumberedPart("tool", () => this.runAndRecord(tool, input, ctx));
  }

  private async runAndRecord(tool: AgentTool, input: unknown, ctx: WorldContext): Promise<unknown> {
    if (!this.journal) return this.execute(tool, input, ctx);
    const startedAt = Date.now();
    const record = (failed: boolean, outcome: Record<string, unknown>): void => {
      this.journal!.record("tool:call", {
        subject: String(ctx.metadata["currentAgentId"] ?? "") || undefined,
        facts: { tool: tool.name, effect: effectOf(tool), failed, durationMs: Date.now() - startedAt },
        content: { input, ...outcome },
      });
    };
    try {
      const result = await this.execute(tool, input, ctx);
      record(false, { result });
      return result;
    } catch (error) {
      record(true, { error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  private async execute(tool: AgentTool, input: unknown, ctx: WorldContext): Promise<unknown> {
    if (effectOf(tool) !== "external") return tool.execute(input, ctx);

    const agentId = String(ctx.metadata["currentAgentId"] ?? "");
    const key = hash([ctx.worldId, agentId, ctx.tickCount, tool.name, input]);
    const call = { key, tool: tool.name, agentId, tick: ctx.tickCount };
    const known = await this.ledger.get(key);
    if (known?.status === "done") {
      this.log("tool:repeated", agentId, { key, tool: tool.name });
      return known.result;
    }
    if (this.replaying) {
      this.log("tool:not_recorded", agentId, { key, tool: tool.name });
      throw new Error(`"${tool.name}" has no recorded result for this call, and a replay calls nothing outside.`);
    }
    if (known && !isReadOnly(tool)) {
      this.log("tool:not_retried", agentId, { key, tool: tool.name, status: known.status });
      throw new Error(`"${tool.name}" was already called with this input and nobody knows if it worked. It was not called again.`);
    }
    return this.call(tool, input, { ...ctx, metadata: { ...ctx.metadata, idempotencyKey: key } }, call);
  }

  private async call(
    tool: AgentTool, input: unknown, ctx: WorldContext, call: Omit<ToolCallRecord, "status">,
  ): Promise<unknown> {
    // First, so that a crash during the call leaves a trace. If it cannot be saved nothing is sent.
    await this.ledger.save({ ...call, status: "started" });
    let result: unknown;
    try {
      result = await withTimeout(tool.execute(input, ctx), tool.timeoutMs);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.log("tool:uncertain", call.agentId, { key: call.key, tool: tool.name, error: message });
      await this.saveOutcome({ ...call, status: "uncertain", error: message });
      throw isReadOnly(tool) ? error : new Error(`${message}. It may have taken effect: do not assume it failed.`);
    }
    await this.saveOutcome({ ...call, status: "done", result });
    return result;
  }

  /** The call was made: a ledger that fails now does not change its outcome. */
  private async saveOutcome(record: ToolCallRecord): Promise<void> {
    try {
      await this.ledger.save(record);
    } catch (error) {
      console.warn(`[ToolRunner] The outcome of "${record.tool}" was not saved. A repeated run will treat it as uncertain:`, error);
    }
  }

  /** The tools of an MCP server. A replay has the ones recorded, without connecting. */
  async mcpTools(worldId: string, agentId: string, server: string, connect: () => Promise<AgentTool[]>): Promise<AgentTool[]> {
    const key = hash([worldId, agentId, "mcp", server]);
    if (this.replaying) {
      const known = await this.ledger.get(key);
      if (!known) throw new Error(`The ledger has no tools of the MCP server "${server}" for agent "${agentId}".`);
      return (known.result as McpToolDefinition[]).map((definition) => ({
        ...definition,
        effect: "external",
        execute: async () => { throw new Error("A replay calls no MCP server."); },
      }));
    }
    const tools = await connect();
    await this.ledger.save({
      key, tool: `mcp:${server}`, agentId, tick: 0, status: "done",
      result: tools.map(({ name, description, inputSchema }): McpToolDefinition => ({ name, description, inputSchema })),
    });
    return tools;
  }
}

async function withTimeout<T>(call: Promise<T>, timeoutMs: number | undefined): Promise<T> {
  if (timeoutMs == null) return call;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer after ${timeoutMs} ms`)), timeoutMs);
  });
  try {
    return await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function hash(parts: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(sorted(parts))).digest("hex");
}

/** The model may write the same arguments in another order. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sorted(v)]));
}
