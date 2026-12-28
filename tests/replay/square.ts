import { WorldEngine } from "../../src/index.js";
import type { AgentMessage, AgentTool, AttentionConfig, LLMResponse, WorldConfig } from "../../src/index.js";

const NEAR = { latitude: 45, longitude: 9 };
export const FAR = { latitude: 46, longitude: 9 };

/** Ada speaks at every tick. Bruno, next to her, answers. Carla is far. Dino is near and has no hearing. */
export async function recordSquare(directory: string, { config = {}, prompts = {}, tools = [], stay = true, attention }: {
  config?: Partial<WorldConfig>; prompts?: Record<string, string[]>; tools?: AgentTool[]; stay?: boolean; attention?: AttentionConfig;
} = {}) {
  const chat = (id: string) => async (messages: AgentMessage[]): Promise<LLMResponse> => {
    (prompts[id] ??= []).push(messages.map(({ content }) => content).join("\n"));
    const usage = { inputTokens: 100, outputTokens: 7 };
    if (tools.length > 0 && messages.at(-1)!.role !== "tool") {
      return { content: "", usage, toolCalls: [{ id: "1", name: tools[0]!.name, arguments: { to: "bruno", text: "a secret" } }] };
    }
    const count = prompts[id]!.length;
    const content = id === "ada" ? `news ${count}` : `${id} heard it ${count}`;
    return { usage, content: JSON.stringify({ actionType: id === "carla" ? "observe" : "speak", content }) };
  };
  const engine = new WorldEngine({
    worldId: "square", runId: "run", maxTicks: 4, initiativeInterval: 1, journal: { directory },
    llm: { baseURL: "http://unused.test", apiKey: "unused", model: "mock" },
    adapterFactory: ({ model }) => ({ chat: chat(model), chatWithTools: chat(model) }),
    interaction: { mode: "perception", defaultSenses: [{ channel: "sound", radiusKm: 0.1 }, { channel: "language" }] },
    ...config,
  });
  if (tools.length > 0) engine.use({ name: "tools", version: "1", tools });
  const add = (id: string, location: typeof NEAR, senses?: []): void => {
    engine.addAgent({
      id, role: "person", name: id, iterationsPerTick: 1, llm: { model: id }, ...(senses ? { senses } : {}),
      profile: { name: id, personality: [], goals: [], location: { current: location } },
      ...(attention ? { attention } : {}),
    });
  };
  add("ada", NEAR);
  add("bruno", NEAR);
  add("carla", FAR);
  add("dino", NEAR, []);
  // Everyone changes place after hearing: who asks now would get another answer.
  if (!stay) engine.on("tick", (tick) => { if (tick === 4) engine.getLocationIndex().update("bruno", FAR); });
  await engine.start();
  return engine;
}
