import { BaseAgent } from "./BaseAgent.js";
import type { AgentStoreOptions } from "./BaseAgent.js";
import { runAgentTurn } from "../graph/AgentGraph.js";
import { z } from "zod";
import type { MessageBus } from "../messaging/MessageBus.js";
import type { LLMAdapter } from "../llm/LLMAdapter.js";
import type {
  AgentConfig,
  AgentAction,
  AgentControlEvent,
} from "../types/AgentTypes.js";
import type { WorldContext } from "../types/WorldTypes.js";
import type { Rule, RulesContext } from "../types/RulesTypes.js";
import type { AgentTool } from "../types/PluginTypes.js";
import {
  evaluationOf,
  readVerdicts,
  withActionIds,
  type EvaluationResult,
  type IdentifiedAction,
} from "./internal/verdicts.js";

export type { EvaluationResult, Verdict } from "./internal/verdicts.js";

const controlRequestSchema = z.object({
  targetAgentId: z.string().min(1),
  action: z.enum(["pause", "resume", "stop"]),
  reason: z.string(),
});

/** Actions that affect nobody else. Control agents are not asked about them. */
export const SAFE_ACTION_TYPES: ReadonlySet<string> = new Set(["observe", "perceive", "finish"]);

/** The rules control agents judge the actions of persons by. */
export function hardRulesFor(rules: RulesContext): Rule[] {
  return [...rules.getRulesForScope("all"), ...rules.getRulesForScope("person")]
    .filter((rule, i, all) =>
      rule.enforcement === "hard" && all.findIndex((other) => other.id === rule.id) === i);
}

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
    if (this.shouldSkipTick(0, false)) return;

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
    if (this.shouldSkipTick(ctx.tickCount, false)) return [];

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

  /**
   * Evaluates actions against hard rules. The result has one entry per action,
   * in the same order. It is empty if the agent does not work in this tick.
   * @param samplingRate - Fraction of non-safe actions to evaluate (0.0-1.0). Default 1.0.
   *   The others are reported as `not_evaluated`. Saves tokens, and requests only above
   *   `EVAL_CHUNK_SIZE` actions.
   */
  async evaluateActions(
    actions: AgentAction[],
    ctx: WorldContext,
    rules: RulesContext,
    samplingRate = 1.0,
  ): Promise<EvaluationResult[]> {
    if (this.shouldSkipTick(ctx.tickCount, false) || actions.length === 0) return [];

    const hardRules = hardRulesFor(rules);
    const identified = withActionIds(actions);
    const results = new Map<string, EvaluationResult>();
    const skip = (action: IdentifiedAction, reason: string): void => {
      results.set(action.actionId, evaluationOf(action, "not_evaluated", { reason }));
    };

    let toEvaluate: IdentifiedAction[] = [];
    const nothingToCheck = hardRules.length === 0 && this.watchPatterns.length === 0;
    for (const action of identified) {
      if (nothingToCheck) skip(action, "no hard rules");
      else if (SAFE_ACTION_TYPES.has(action.actionType)) skip(action, "affects nobody else");
      else toEvaluate.push(action);
    }

    // Apply sampling: evaluate only a fraction of actions when rate < 1.0
    if (samplingRate < 1.0 && toEvaluate.length > 1) {
      const sampleCount = Math.max(1, Math.ceil(toEvaluate.length * samplingRate));
      // Deterministic shuffle: action IDs contain the tick
      const shuffled = [...toEvaluate].sort((a, b) => simpleHash(a.actionId) - simpleHash(b.actionId));
      for (const action of shuffled.slice(sampleCount)) skip(action, "left out by sampling");
      toEvaluate = shuffled.slice(0, sampleCount);
    }

    if (toEvaluate.length > 0) {
      const rulesText = hardRules.map((rule) => `[${rule.id}] ${rule.instruction}`).join("\n");
      const chunks: IdentifiedAction[][] = [];
      for (let i = 0; i < toEvaluate.length; i += ControlAgent.EVAL_CHUNK_SIZE) {
        chunks.push(toEvaluate.slice(i, i + ControlAgent.EVAL_CHUNK_SIZE));
      }
      const evaluated = await Promise.all(
        chunks.map((chunk) => this.evaluateChunk(chunk, ctx, rulesText)),
      );
      for (const result of evaluated.flat()) results.set(result.actionId, result);
    }

    return identified.map((action) => results.get(action.actionId)!);
  }

  private async evaluateChunk(
    actions: IdentifiedAction[],
    ctx: WorldContext,
    rulesText: string,
  ): Promise<EvaluationResult[]> {
    const actionsText = actions
      .map(({ actionId, agentId, actionType, payload }) =>
        JSON.stringify({ actionId, agentId, actionType, payload }))
      .join("\n");

    try {
      const result = await runAgentTurn({
        llm: this.llm,
        tools: [this.buildControlAgentTool()],
        maxIterations: 5,
        worldContext: ctx,
        messages: [
          {
            role: "system" as const,
            content: `Sei un agente di governance. Valuta le seguenti azioni rispetto alle regole.
Rispondi SOLO con un JSON array che contiene un elemento per ogni azione, con il suo actionId copiato identico: [{"actionId": string, "verdict": "approved"|"blocked"|"warned", "reason"?: string, "suggestion"?: string}].
"blocked" se l'azione viola una regola hard, "warned" se è al limite, "approved" se rispetta le regole. Un'azione senza verdetto non è approvata.
Se un agente viola regole hard, usa il tool control_agent per fermarlo.

REGOLE HARD:
${rulesText}

PATTERN MONITORATI:
${this.watchPatterns.join("\n")}`,
          },
          {
            role: "user" as const,
            // Small models copy the shape they saw last, so the answer to fill in comes at the end.
            content: `Valuta queste azioni del tick ${ctx.tickCount}:\n${actionsText}\n\nSe un agente va fermato o messo in pausa, chiama prima lo strumento control_agent. Poi rispondi con questo array JSON, senza altro testo, scegliendo un verdict per ogni actionId:\n${
              JSON.stringify(actions.map(({ actionId }) => ({
                actionId, verdict: "approved | warned | blocked", reason: "...",
              })))
            }`,
          },
        ],
      });
      const answer = result.messages.at(-1);
      return readVerdicts(answer?.role === "assistant" ? answer.content : "", actions);
    } catch (error) {
      const reason = `the evaluation failed: ${error instanceof Error ? error.message : String(error)}`;
      return actions.map((action) => evaluationOf(action, "undecided", { reason }));
    }
  }
}

function simpleHash(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  return hash;
}
