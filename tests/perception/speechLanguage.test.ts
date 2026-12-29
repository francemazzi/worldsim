import { describe, expect, it } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMAdapterFactory } from "../../src/llm/LLMAdapterPool.js";
import type { AgentMessage } from "../../src/types/AgentTypes.js";
import type { SenseConfig } from "../../src/types/PerceptionTypes.js";

const sound: SenseConfig = { channel: "sound", radiusKm: 0.05 };

/** Speakers say their line at every tick; the others listen. Returns the last prompt of each. */
async function talk(
  agents: Record<string, { languages?: string[]; at?: number; says?: object }>,
): Promise<Record<string, string>> {
  const prompts: Record<string, string> = {};
  const adapterFactory: LLMAdapterFactory = () => {
    const chat = async (messages: AgentMessage[]) => {
      const text = messages.map((message) => message.content).join("\n");
      const id = /Name: (\w+)/.exec(text)?.[1];
      if (!id) return { content: "[]" };
      prompts[id] = text;
      return { content: JSON.stringify(agents[id]!.says ?? { actionType: "observe", content: "ok" }) };
    };
    return { chat, chatWithTools: chat };
  };
  const engine = new WorldEngine({
    worldId: "w", maxTicks: 3, tickIntervalMs: 0, maxConcurrentAgents: 1,
    llm: { baseURL: "http://localhost", apiKey: "test", model: "test" },
    adapterFactory,
    interaction: { mode: "perception", disableBroadcastFallback: true },
  });
  for (const [id, { languages, at = 9 }] of Object.entries(agents)) {
    engine.addAgent({
      id, role: "person", name: id, alwaysThink: true,
      senses: [sound, { channel: "language", ...(languages ? { languages } : {}) }],
      profile: { name: id, personality: ["calm"], goals: [], location: { current: { latitude: 45, longitude: at } } },
    });
  }
  await engine.start();
  return prompts;
}

const say = (content: string, extra: object = {}) => ({ actionType: "speak", content, ...extra });

describe("language of the speech", () => {
  it("hides the words from who does not know the language of the speaker", async () => {
    const prompts = await talk({
      greta: { languages: ["de"], says: say("die Ernte ist gut", { topicId: "ERNTE" }) },
      italo: { languages: ["it"] },
      bruna: { languages: ["it", "de-CH"] },
    });
    expect(prompts["italo"]).toContain("greta says: \"(you do not understand the language)\"");
    expect(prompts["italo"]).not.toMatch(/ernte/i);
    expect(prompts["bruna"]).toContain("die Ernte ist gut");
  });

  it("prefers the language stated by the action", async () => {
    const prompts = await talk({
      greta: { languages: ["de", "it"], says: say("il raccolto", { metadata: { language: "it" } }) },
      italo: { languages: ["it"] },
    });
    expect(prompts["italo"]).toContain("il raccolto");
    expect(prompts["greta"]).toContain("one of: de, it");
  });

  it("is understood by every listener when nothing says which one it is", async () => {
    const prompts = await talk({
      nemo: { says: say("hello there") },
      italo: { languages: ["it"] },
    });
    expect(prompts["italo"]).toContain("hello there");
  });

  it("shows only the topic participants the agent has perceived", async () => {
    // 40 m apart: greta hears both, the two ends do not hear each other.
    const says = say("ciao", { topicId: "MARKET" });
    const prompts = await talk({
      left: { at: 9, says },
      greta: { at: 9.0005, says },
      right: { at: 9.001, says },
    });
    const participants = (id: string) => /Participants: (.*)/.exec(prompts[id]!)?.[1];
    expect(participants("left")).toBe("greta");
    expect(participants("right")).toBe("greta");
    expect(participants("greta")?.split(", ").sort()).toEqual(["left", "right"]);
  });
});
