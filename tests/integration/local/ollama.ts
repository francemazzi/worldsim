import { WorldEngine } from "../../../src/engine/WorldEngine.js";
import { OpenAICompatAdapter } from "../../../src/llm/OpenAICompatAdapter.js";
import type { LLMResponse } from "../../../src/llm/LLMAdapter.js";
import type { AgentConfig, AgentMessage } from "../../../src/types/AgentTypes.js";
import type { WorldConfig, WorldEvent } from "../../../src/types/WorldTypes.js";

/** Only this computer: these tests never send anything elsewhere. */
export const OLLAMA = "http://localhost:11434";
export const MODEL = process.env.OLLAMA_MODEL ?? "llama3.1:8b";

export interface ModelCall {
  agent: string;
  tick: number;
  prompt: string;
  answer: string;
}

/** A world where every call goes to Ollama, and is kept with the agent that made it. */
export function localWorld(config: Partial<WorldConfig>, agents: AgentConfig[]) {
  const calls: ModelCall[] = [];
  // Ollama ignores the key. Here it names the agent, so that each one has its own adapter.
  const llm = { baseURL: `${OLLAMA}/v1`, apiKey: "world", model: MODEL, temperature: 0.6, maxTokens: 300 };
  const engine: WorldEngine = new WorldEngine({
    worldId: "local",
    locale: "it",
    llm,
    ...config,
    adapterFactory: (own) => {
      const adapter = new OpenAICompatAdapter(own);
      const agent = own.apiKey;
      const keep = async (messages: AgentMessage[], answer: Promise<LLMResponse>): Promise<LLMResponse> => {
        const tick = engine.getMessageBus().currentTick;
        const response = await answer;
        calls.push({
          agent, tick,
          prompt: messages.map((m) => m.content).join("\n"),
          answer: response.content + JSON.stringify(response.toolCalls ?? []),
        });
        return response;
      };
      return {
        chat: (messages, options) => keep(messages, adapter.chat(messages, options)),
        chatWithTools: (messages, tools, options) => keep(messages, adapter.chatWithTools(messages, tools, options)),
      };
    },
  });
  for (const agent of agents) {
    engine.addAgent({ iterationsPerTick: 1, ...agent, llm: { ...llm, apiKey: agent.id } });
  }
  return {
    engine,
    calls,
    promptsOf: (agent: string) => calls.filter((c) => c.agent === agent),
    ticksWith: (agent: string, marker: string) =>
      [...new Set(calls.filter((c) => c.agent === agent && c.prompt.includes(marker)).map((c) => c.tick))],
  };
}

/** The model did not do what the test is about, so the test proves nothing. That is a failure. */
export function requireConclusive(happened: boolean, what: string, calls: readonly ModelCall[]): void {
  if (happened) return;
  const answers = calls.slice(0, 6).map((c) => `${c.agent}@${c.tick}: ${c.answer.replace(/\s+/g, " ").slice(0, 300)}`);
  throw new Error(`Not conclusive: ${MODEL} did not ${what}. Run it again.\n${answers.join("\n")}`);
}

/** How often the model missed the required formats. */
export function formatErrors(log: readonly WorldEvent[]) {
  const count = (test: (event: WorldEvent) => boolean) => log.filter(test).length;
  const verdictOf = (event: WorldEvent) => (event.payload as { verdict?: string } | undefined)?.verdict;
  return {
    invalid: count((e) => e.type === "action:invalid"),
    actions: count((e) => /^action:(executed|warned|blocked|undecided)$/.test(e.type)),
    undecided: count((e) => verdictOf(e) === "undecided"),
    judged: count((e) => ["allowed", "warned", "blocked", "undecided"].includes(verdictOf(e) ?? "")),
    blocked: count((e) => e.type === "action:blocked"),
    errors: count((e) => e.type === "agent:error"),
  };
}
