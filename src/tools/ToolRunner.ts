import { createHash } from "node:crypto";
import { sorted } from "../journal/fingerprint.js";
import type { RunJournal } from "../journal/RunJournal.js";
import type { RunReplay, UnfinishedCall } from "../journal/RunReplay.js";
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
    private readonly replay?: RunReplay | undefined,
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
      const result = this.replay?.active ? await this.repeat(this.replay, tool, input, ctx) : await this.execute(tool, input, ctx);
      record(false, { result });
      return result;
    } catch (error) {
      record(true, { error: messageOf(error) });
      throw error;
    }
  }

  /**
   * What happens in the simulated world happens again, and must give the same. What reaches outside
   * does not: the agent gets what it got then.
   */
  private async repeat(replay: RunReplay, tool: AgentTool, input: unknown, ctx: WorldContext): Promise<unknown> {
    const agentId = String(ctx.metadata["currentAgentId"] ?? "");
    const recorded = replay.toolCall(agentId, tool.name, input);
    const effect = effectOf(tool);
    if (effect === "read" || effect === "simulated-write") {
      const outcome = await tool.execute(input, ctx).then((result: unknown) => ({ result }), (error: unknown) => ({ error }));
      replay.checkResult(agentId, tool.name, recorded, "error" in outcome ? { error: messageOf(outcome.error) } : outcome);
      if ("error" in outcome) throw outcome.error;
      return outcome.result;
    }
    const event = replay.toolEvent(agentId, tool.name, input, hash([ctx.worldId, agentId, ctx.tickCount, tool.name, input]));
    if (event) this.log(event.type, agentId, event.payload);
    if (recorded.error !== undefined) throw new Error(recorded.error);
    return recorded.result;
  }

  /** Remembers calls that were made before an interruption, so that they are not made again. */
  async remember(worldId: string, calls: readonly UnfinishedCall[]): Promise<void> {
    for (const { agentId, tick, tool, input, outcome } of calls) {
      const key = hash([worldId, agentId, tick, tool, input]);
      if (await this.ledger.get(key)) continue;
      const status = "error" in outcome ? "uncertain" : "done";
      await this.ledger.save({ key, tool, agentId, tick, status, ...outcome });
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
    if (this.replaying && !this.replay) {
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
      const message = messageOf(error);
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
    if (this.replay ? !this.replay.goesLive : this.replaying) {
      const known = this.replay ? { result: this.replay.mcpTools(agentId, server) } : await this.ledger.get(key);
      if (!known?.result) throw new Error(`The recording has no tools of the MCP server "${server}" for agent "${agentId}".`);
      return (known.result as McpToolDefinition[]).map((definition) => ({
        ...definition,
        effect: "external",
        execute: async () => { throw new Error("A replay calls no MCP server."); },
      }));
    }
    const tools = await connect();
    const definitions = tools.map(({ name, description, inputSchema }): McpToolDefinition => ({ name, description, inputSchema }));
    await this.ledger.save({ key, tool: `mcp:${server}`, agentId, tick: 0, status: "done", result: definitions });
    this.journal?.record("mcp:tools", { subject: agentId, facts: { server, tools: definitions.map(({ name }) => name) }, content: { tools: definitions } });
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

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
