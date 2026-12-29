import { createHash } from "node:crypto";
import {
  EconomyPlugin, FiniteResourcesPlugin, InMemoryGraphStore, InMemoryMemoryStore, WorldEngine, worldRandom,
} from "../../src/index.js";
import type { AgentMessage, AgentTool, EmbeddingAdapter, LLMResponse, VectorEntry, VectorStore, WorldConfig } from "../../src/index.js";

export const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const digest = (text: string): number => parseInt(createHash("md5").update(text).digest("hex").slice(0, 6), 16);

export interface Outside {
  models: number;
  embeddings: number;
  calls: Array<{ tick: number; agentId: string; input: unknown }>;
}

export interface VillageOptions {
  /** Every call to a model, an embedding or an external tool fails. */
  offline?: boolean;
  /** Changes what models answer. */
  mood?: string;
  /** The tick from which `mood` counts. Default: 0, before the first one. */
  moodFromTick?: number;
  greeting?: string;
  tools?: AgentTool[];
  /** The process is killed at this call to a model, with no time to save anything. */
  dieAtCall?: number;
}

export const PEOPLE = ["ada", "bruno", "carla", "dino"];

function createVectorStore(): VectorStore {
  const entries = new Map<string, VectorEntry>();
  const score = (a: number[], b: number[]): number => 1 - Math.hypot(...a.map((x, i) => x - b[i]!)) / 3;
  return {
    upsert: async (entry) => { entries.set(entry.id, entry); },
    upsertBatch: async (batch) => { for (const entry of batch) entries.set(entry.id, entry); },
    search: async ({ agentId, embedding, topK = 5 }) => [...entries.values()]
      .filter((entry) => entry.agentId === agentId)
      .map((entry) => ({ entry, score: score(entry.embedding, embedding!) }))
      .sort((a, b) => b.score - a.score).slice(0, topK),
    delete: async (_agentId, ids) => { for (const id of ids) entries.delete(id); },
    clear: async () => entries.clear(),
  };
}

/** A world with a bit of everything. The answers depend on every word of the prompt and take random times. */
export function createVillage(config: Partial<WorldConfig> = {}, { offline = false, mood = "", moodFromTick = 0, greeting = "Be kind.", tools = [], dieAtCall }: VillageOptions = {}) {
  const outside: Outside = { models: 0, embeddings: 0, calls: [] };
  let tick = 0;
  const reach = async (what: "models" | "embeddings"): Promise<void> => {
    if (offline) throw new Error("There is no network.");
    outside[what]++;
    await pause(Math.random() * 3);
  };
  const chat = async (messages: AgentMessage[]): Promise<LLMResponse> => {
    await reach("models");
    if (dieAtCall && outside.models >= dieAtCall) process.kill(process.pid, "SIGKILL");
    const prompt = messages.map(({ content }) => content).join("\n");
    const usage = { inputTokens: prompt.length, outputTokens: 20 };
    if (/Evaluate these actions|Valuta queste azioni/.test(prompt)) {
      const verdicts = [...prompt.matchAll(/"actionId":"([^"]+)","agentId"/g)]
        .map(([, actionId]) => ({ actionId, verdict: digest(actionId!) % 4 === 0 ? "warned" : "allowed", reason: "seen" }));
      return { content: JSON.stringify(verdicts), usage };
    }
    const dice = digest((tick >= moodFromTick ? mood : "") + prompt);
    const call = (name: string, args: Record<string, unknown>): LLMResponse => ({ content: "", usage, toolCalls: [{ id: "1", name, arguments: args }] });
    if (messages.at(-1)!.role !== "tool") {
      if (dice % 5 === 0) return call("buy_goods", { good: "bread", quantity: 1, seller: "shop" });
      if (dice % 5 === 1) return call("ask_oracle", { question: `question ${dice % 7}` });
      if (dice % 5 === 2) return call("throw_dice", {});
      if (dice % 5 === 3) return call("use_entity", { entityId: "well", verb: "drink" });
    }
    return {
      usage,
      content: JSON.stringify({ actionType: dice % 3 === 0 ? "observe" : "speak", content: `words ${dice % 1000}`, stateUpdate: { mood: `mood ${dice % 50}`, energy: dice % 100 } }),
    };
  };
  const embed = async (text: string): Promise<number[]> => {
    await reach("embeddings");
    return Array.from({ length: 8 }, (_, i) => digest(`${i}${text}`) / 0xffffff);
  };
  const embeddingAdapter: EmbeddingAdapter = { dimensions: 8, embed, embedBatch: (texts) => Promise.all(texts.map(embed)) };
  const oracle: AgentTool = {
    name: "ask_oracle", description: "Asks somebody outside", effect: "external", inputSchema: { type: "object" },
    execute: async (input, ctx) => {
      if (offline) throw new Error("There is no network.");
      outside.calls.push({ tick: ctx.tickCount, agentId: String(ctx.metadata["currentAgentId"]), input });
      return { answer: digest(`${JSON.stringify(input)}${ctx.tickCount}`) % 100 };
    },
  };
  const dice: AgentTool = {
    name: "throw_dice", description: "Throws a dice", effect: "simulated-write", inputSchema: { type: "object" },
    execute: async () => ({ dice: Math.ceil(worldRandom() * 6) }),
  };

  const graphStore = new InMemoryGraphStore();
  const memoryStore = new InMemoryMemoryStore();
  const engine = new WorldEngine({
    worldId: "village", maxTicks: 6, tickMinutes: 60,
    llm: { baseURL: "http://unused.test", apiKey: "unused-credential", model: "mock" }, adapterFactory: () => ({ chat, chatWithTools: chat }),
    graphStore, memoryStore, vectorStore: createVectorStore(), embeddingAdapter,
    initiativeInterval: 1,
    interaction: { mode: "perception", defaultSenses: [{ channel: "sound", radiusKm: 0.1 }, { channel: "sight", radiusKm: 0.1 }, { channel: "language" }] },
    ...config,
  });
  engine.on("tick", (now) => { tick = now; });
  const resources = new FiniteResourcesPlugin();
  const economy = new EconomyPlugin({
    market: "market", resources,
    holders: { shop: { goods: { bread: 9 }, forSale: { bread: 9 } }, ...Object.fromEntries(PEOPLE.map((id) => [id, { money: 20 }])) },
  });
  engine.use(resources).use(economy).use({ name: "village-tools", version: "1", tools: [oracle, dice, ...tools] });
  engine.addEntity({ id: "market", kind: "object", state: { prices: { bread: 2 } } });
  engine.addEntity({ id: "well", kind: "object", state: { quantity: 9 }, position: { latitude: 45, longitude: 9 }, affordances: [{ verb: "drink", consumes: 1 }] });
  engine.addAgent({ id: "governor", role: "control", name: "Governor" });
  PEOPLE.forEach((id, i) => engine.addAgent({
    id, role: "person", name: id, iterationsPerTick: 2, systemPrompt: greeting,
    profile: { name: id, personality: ["curious"], goals: ["get through the drought"], location: { current: { latitude: 45 + i * 0.0002, longitude: 9 } } },
    needs: { needs: [{ id: "thirst", value: 0.2, decayPerTick: 0.05 }] },
  }));
  engine.intervene({ id: "drought", atTick: 2, publicEvent: { text: "The river is dry." }, entityState: { market: { prices: { bread: 3 } } } });
  engine.intervene({ id: "ration", atTick: 3, rulesPatch: { add: [{ id: "one-bucket", priority: 1, scope: "all", instruction: "One bucket each.", enforcement: "soft" }] } });
  return { engine, economy, resources, graphStore, memoryStore, outside };
}
