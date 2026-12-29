import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import type { LLMAdapterFactory } from "../../src/llm/LLMAdapterPool.js";
import type { AgentMessage } from "../../src/types/AgentTypes.js";

export interface RecordedPrompt {
  tick: number;
  text: string;
}

/** A fake model that always observes, and keeps the prompts of person agents with their tick. */
export function promptRecorder(): { prompts: RecordedPrompt[]; adapterFactory: LLMAdapterFactory } {
  const prompts: RecordedPrompt[] = [];
  const chat = async (messages: AgentMessage[]): Promise<LLMResponse> => {
    const text = messages.map((message) => message.content).join("\n");
    const tick = /Tick (\d+), itera(?:tion|zione)/.exec(text)?.[1];
    if (tick) prompts.push({ tick: Number(tick), text });
    return { content: tick ? '{"actionType":"observe","content":"ok"}' : "[]" };
  };
  return { prompts, adapterFactory: () => ({ chat, chatWithTools: chat }) };
}

/** Ticks whose prompts contain `marker`, in order and without repetitions. */
export function ticksWith(prompts: RecordedPrompt[], marker: string): number[] {
  return [...new Set(prompts.filter((p) => p.text.includes(marker)).map((p) => p.tick))];
}
