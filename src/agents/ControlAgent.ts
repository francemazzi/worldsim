import { BaseAgent } from "./BaseAgent.js";
import type { AgentStoreOptions } from "./BaseAgent.js";
import { buildControlGraph } from "../graph/ControlGraph.js";
import { z } from "zod";
import type { MessageBus } from "../messaging/MessageBus.js";
import type { LLMAdapter } from "../llm/LLMAdapter.js";
import type {
  AgentConfig,
  AgentAction,
  AgentControlEvent,
} from "../types/AgentTypes.js";
import type { WorldContext } from "../types/WorldTypes.js";
import type { RulesContext } from "../types/RulesTypes.js";
import type { AgentTool } from "../types/PluginTypes.js";

export interface EvaluationResult {
  agentId: string;
  actionType: string;
  verdict: "approved" | "blocked" | "warned";
  reason?: string;
  suggestion?: string;
}

const controlRequestSchema = z.object({
  targetAgentId: z.string().min(1),
  action: z.enum(["pause", "resume", "stop"]),
  reason: z.string(),
});

export class ControlAgent extends BaseAgent {
  private watchPatterns: string[] = [];

  constructor(
    config: AgentConfig,
    llm: LLMAdapter,
    bus: MessageBus,
    options?: AgentStoreOptions,
  ) {
    super(config, llm, bus, options);
  }

  private buildControlAgentTool(): AgentTool {
    const agentId = this.config.id;
    const notifyEngine = this.notifyEngine.bind(this);

    return {
      name: "control_agent",
      description: `Controlla il ciclo di vita di un PersonAgent. Usa questo tool quando un agente viola regole 'hard' e deve essere fermato, oppure quando un agente sospeso deve essere riattivato. Azioni: 'pause' (temporaneo), 'resume' (riattiva), 'stop' (definitivo). NON usare 'stop' a meno che la violazione sia critica e irreversibile. NON usare su agenti con role='control'.`,
      inputSchema: {
        type: "object",
        properties: {
          targetAgentId: { type: "string" },
          action: { type: "string", enum: ["pause", "resume", "stop"] },
          reason: { type: "string" },
        },
        required: ["targetAgentId", "action", "reason"],
      },
      async execute(input: unknown, ctx: WorldContext): Promise<unknown> {
        const parsed = controlRequestSchema.safeParse(input);
        if (!parsed.success) {
          return { success: false, message: parsed.error.issues[0]?.message ?? "Input non valido." };
        }
        const { targetAgentId, action, reason } = parsed.data;

        const event: AgentControlEvent = {
          type: `agent:${action}`,
          agentId: targetAgentId,
          requestedBy: agentId,
          tick: ctx.tickCount,
          reason,
        };

        notifyEngine("governance", event);

        return {
          success: true,
          message: `${action} richiesto per ${targetAgentId}: ${reason}`,
        };
      },
    };
  }

  async bootstrap(rules: RulesContext): Promise<void> {
    if (this.shouldSkipTick()) return;

    const systemPrompt = this.buildSystemPrompt(rules);
    const response = await this.llm.chat([
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content:
          "Date queste regole, quali sono i pattern critici che devo monitorare durante la simulazione? Restituisci una lista JSON di pattern da osservare.",
      },
    ]);

    try {
      const jsonMatch = response.content.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        this.watchPatterns = JSON.parse(jsonMatch[0]) as string[];
      }
    } catch {
      this.watchPatterns = [response.content];
    }
  }

  async tick(ctx: WorldContext, _rules: RulesContext): Promise<AgentAction[]> {
    if (this.shouldSkipTick()) return [];

    return [
      {
        agentId: this.id,
        actionType: "observe",
        payload: { watchPatterns: this.watchPatterns },
        tick: ctx.tickCount,
      },
    ];
  }

  private static readonly EVAL_CHUNK_SIZE = 20;
  private static readonly SAFE_ACTION_TYPES: Set<string> = new Set(["observe", "finish"]);

  /**
   * Evaluates actions against hard rules.
   * @param samplingRate - Fraction of non-safe actions to evaluate (0.0-1.0). Default 1.0.
   *   Actions not sampled are auto-approved. Useful at scale to reduce LLM calls.
   */
  async evaluateActions(
    actions: AgentAction[],
    ctx: WorldContext,
    rules: RulesContext,
    samplingRate = 1.0,
  ): Promise<EvaluationResult[]> {
    if (this.shouldSkipTick() || actions.length === 0) return [];

    const hardRules = rules
      .getRulesForScope("all")
      .filter((r) => r.enforcement === "hard");

    const personHardRules = rules
      .getRulesForScope("person")
      .filter((r) => r.enforcement === "hard");

    const allHardRules = [...hardRules, ...personHardRules];
    if (allHardRules.length === 0 && this.watchPatterns.length === 0) {
      return actions.map((a) => ({
        agentId: a.agentId,
        actionType: a.actionType,
        verdict: "approved" as const,
      }));
    }

    // Pre-filter: auto-approve safe action types (observe, finish)
    const safeResults: EvaluationResult[] = [];
    let actionsToEvaluate: AgentAction[] = [];

    for (const action of actions) {
      if (ControlAgent.SAFE_ACTION_TYPES.has(action.actionType)) {
        safeResults.push({
          agentId: action.agentId,
          actionType: action.actionType,
          verdict: "approved",
        });
      } else {
        actionsToEvaluate.push(action);
      }
    }

    if (actionsToEvaluate.length === 0) return safeResults;

    // Apply sampling: evaluate only a fraction of actions when rate < 1.0
    if (samplingRate < 1.0 && actionsToEvaluate.length > 1) {
      const sampleCount = Math.max(1, Math.ceil(actionsToEvaluate.length * samplingRate));
      // Deterministic shuffle using tick as seed
      const shuffled = [...actionsToEvaluate].sort(
        (a, b) => simpleHash(`${a.agentId}:${ctx.tickCount}`) - simpleHash(`${b.agentId}:${ctx.tickCount}`),
      );
      const sampled = shuffled.slice(0, sampleCount);
      const skipped = shuffled.slice(sampleCount);

      // Auto-approve skipped actions
      for (const action of skipped) {
        safeResults.push({
          agentId: action.agentId,
          actionType: action.actionType,
          verdict: "approved",
        });
      }
      actionsToEvaluate = sampled;
    }

    const rulesStr = allHardRules
      .map((r) => `[${r.id}] ${r.instruction}`)
      .join("\n");

    // Build the control graph once for all chunks (reuse within same tick)
    const tools = [this.buildControlAgentTool()];
    const graph = buildControlGraph({ llm: this.llm, tools, worldContext: ctx });

    // Chunk remaining actions for parallel evaluation
    const chunks: AgentAction[][] = [];
    for (let i = 0; i < actionsToEvaluate.length; i += ControlAgent.EVAL_CHUNK_SIZE) {
      chunks.push(actionsToEvaluate.slice(i, i + ControlAgent.EVAL_CHUNK_SIZE));
    }

    const chunkPromises = chunks.map((chunk) =>
      this.evaluateChunkWithGraph(chunk, ctx, rulesStr, graph),
    );
    const chunkResults = await Promise.all(chunkPromises);

    return [...safeResults, ...chunkResults.flat()];
  }

  private async evaluateChunk(
    actions: AgentAction[],
    ctx: WorldContext,
    rulesStr: string,
  ): Promise<EvaluationResult[]> {
    const tools = [this.buildControlAgentTool()];
    const graph = buildControlGraph({ llm: this.llm, tools, worldContext: ctx });
    return this.evaluateChunkWithGraph(actions, ctx, rulesStr, graph);
  }

  private async evaluateChunkWithGraph(
    actions: AgentAction[],
    ctx: WorldContext,
    rulesStr: string,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    graph: any,
  ): Promise<EvaluationResult[]> {
    const actionsStr = actions
      .map(
        (a) =>
          `Agent ${a.agentId} (${a.actionType}): ${JSON.stringify(a.payload)}`,
      )
      .join("\n");

    const result = await graph.invoke({
      messages: [
        {
          role: "system" as const,
          content: `Sei un agente di governance. Valuta le seguenti azioni rispetto alle regole.
Per ogni azione, rispondi con un JSON array: [{"agentId": string, "actionType": string, "verdict": "approved"|"blocked"|"warned", "reason"?: string, "suggestion"?: string}].
Se un agente viola regole hard, usa il tool control_agent per fermarlo.

REGOLE HARD:
${rulesStr}

PATTERN MONITORATI:
${this.watchPatterns.join("\n")}`,
        },
        {
          role: "user" as const,
          content: `Valuta queste azioni del tick ${ctx.tickCount}:\n${actionsStr}`,
        },
      ],
    });

    const lastMsg = result.messages[result.messages.length - 1];
    if (!lastMsg) {
      return actions.map((a) => ({
        agentId: a.agentId,
        actionType: a.actionType,
        verdict: "approved" as const,
      }));
    }

    try {
      const jsonMatch = lastMsg.content.match(/\[[\s\S]*\]/);
      if (jsonMatch) {
        return JSON.parse(jsonMatch[0]) as EvaluationResult[];
      }
    } catch {
      // Fall through to default
    }

    return actions.map((a) => ({
      agentId: a.agentId,
      actionType: a.actionType,
      verdict: "approved" as const,
    }));
  }
}

function simpleHash(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return hash;
}
