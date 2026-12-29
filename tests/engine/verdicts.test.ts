import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import type { AgentMessage } from "../../src/types/AgentTypes.js";
import type { Rule } from "../../src/types/RulesTypes.js";

const RULE: Rule = { id: "r", priority: 1, scope: "all", instruction: "Be kind", enforcement: "hard" };

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** One person speaks twice in one tick. Each controller answers with the verdicts it is given, in order. */
async function run(controllers: Record<string, string[]>) {
  const engine = new WorldEngine({
    worldId: "verdicts",
    maxTicks: 1,
    // The controllers see all the actions of a tick together.
    governance: { mode: "observe" },
    llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
    adapterFactory: ({ model }) => {
      const chat = async (messages: AgentMessage[]): Promise<LLMResponse> => {
        if (model === "person") return { content: '{"actionType":"speak","content":"hello"}' };
        const ids = messages.at(-1)!.content.split("\n")
          .flatMap((line) => line.startsWith("{") ? [(JSON.parse(line) as { actionId: string }).actionId] : []);
        return {
          content: JSON.stringify(ids.map((actionId, i) => ({ actionId, verdict: controllers[model]?.[i] }))),
        };
      };
      return { chat, chatWithTools: chat };
    },
  });
  engine.intervene({ id: "rule", rulesPatch: { add: [RULE] } });
  engine.addAgent({ id: "p", role: "person", name: "p", iterationsPerTick: 2, llm: { model: "person" } });
  for (const id of Object.keys(controllers)) {
    engine.addAgent({ id, role: "control", name: id, llm: { model: id } });
  }
  await engine.start();
  return engine.getEventLog()
    .filter((e) => e.type.startsWith("action:"))
    .map((e) => `${(e.payload as { actionId: string }).actionId} ${e.type}`);
}

describe("logged verdicts", () => {
  it("belong to one action, also when an agent repeats itself", async () => {
    expect(await run({ c1: ["allowed", "blocked"] })).toEqual(["p:1:1 action:executed", "p:1:2 action:blocked"]);
  });

  it("are the strictest when control agents disagree", async () => {
    expect(await run({ c1: ["allowed", "warned"], c2: ["blocked", "allowed"] }))
      .toEqual(["p:1:1 action:blocked", "p:1:2 action:warned"]);
    expect(await run({ c1: ["allowed", "allowed"], c2: ["allowed"] }))
      .toEqual(["p:1:1 action:executed", "p:1:2 action:undecided"]);
  });
});
