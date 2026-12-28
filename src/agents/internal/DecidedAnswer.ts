import type { LLMAdapter, LLMResponse, ToolCall } from "../../llm/LLMAdapter.js";
import type { PolicyDecision } from "../../types/PolicyTypes.js";

/**
 * Gives a decision that is already taken in the form of a model's answers, so that it goes through
 * the same checks. Nothing is asked to a model.
 */
export class DecidedAnswer implements LLMAdapter {
  /** With 1 the turn ends after the tools. */
  readonly rounds: number;
  private toolCalls: ToolCall[];
  private readonly answer: string;

  constructor({ toolCalls = [], ...action }: PolicyDecision) {
    this.toolCalls = toolCalls.map(({ name, arguments: input = {} }, i) => ({ id: `call-${i + 1}`, name, arguments: input }));
    this.answer = JSON.stringify(action);
    this.rounds = this.toolCalls.length > 0 && !action.actionType ? 1 : 2;
  }

  async chat(): Promise<LLMResponse> {
    const toolCalls = this.toolCalls.splice(0);
    return toolCalls.length > 0 ? { content: "", toolCalls } : { content: this.answer };
  }

  chatWithTools(): Promise<LLMResponse> {
    return this.chat();
  }
}
