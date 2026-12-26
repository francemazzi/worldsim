import { describe, expect, it } from "vitest";
import { PersonAgent } from "../../src/agents/PersonAgent.js";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMAdapter } from "../../src/llm/LLMAdapter.js";
import { MessageBus } from "../../src/messaging/MessageBus.js";
import type { AgentConfig, AgentMessage } from "../../src/types/AgentTypes.js";

const silent: LLMAdapter = {
  chat: async () => ({ content: '{"actionType":"finish","content":""}' }),
  chatWithTools: async () => ({ content: '{"actionType":"finish","content":""}' }),
};

function person(id: string, config: Partial<AgentConfig> = {}): PersonAgent {
  return new PersonAgent({ id, role: "person", name: id, ...config }, silent, new MessageBus());
}

describe("agent state isolation", () => {
  it("keeps knowledge, beliefs, custom data and goals of one agent out of the others", () => {
    const a = person("a");
    const b = person("b");
    a.updateInternalState({
      knowledge: { secret: "vault code" },
      beliefs: { trust: 1 },
      custom: { note: "mine" },
    });
    const later = person("later");

    for (const other of [b, later]) {
      expect(other.getInternalState()).toMatchObject({ goals: [], beliefs: {}, knowledge: {}, custom: {} });
      expect(other.getInternalState().knowledge).toEqual({});
    }
    expect(a.getInternalState().knowledge).toEqual({ secret: "vault code" });
  });

  it("copies an initialState shared by several agents", () => {
    const initialState = { knowledge: { facts: ["public"] }, goals: ["live"] };
    const a = person("a", { initialState });
    const b = person("b", { initialState });
    a.updateInternalState({ knowledge: { secret: 1 } });
    initialState.knowledge.facts.push("added later");
    initialState.goals.push("added later");

    expect(b.getInternalState()).toMatchObject({ knowledge: { facts: ["public"] }, goals: ["live"] });
    expect(initialState.knowledge).not.toHaveProperty("secret");
  });

  it("is not changed through a snapshot, a chat context or the object passed to an update", async () => {
    const a = person("a", { initialState: { knowledge: { nested: { list: [1] } } } });
    const update = { goals: ["one"], custom: { box: { open: false } } };
    a.updateInternalState(update);

    update.goals.push("two");
    update.custom.box.open = true;
    const rules = { ruleSets: [], getRulesForScope: () => [] };
    const chat = await a.buildChatContext(rules as unknown as Parameters<typeof a.buildChatContext>[0]);
    for (const snapshot of [a.getInternalState(), chat.state]) {
      snapshot.goals.push("three");
      (snapshot.knowledge["nested"] as { list: number[] }).list.push(2);
    }

    expect(a.getInternalState()).toMatchObject({
      goals: ["one"],
      custom: { box: { open: false } },
      knowledge: { nested: { list: [1] } },
    });
  });

  it("copies dates, maps, sets and cycles, and keeps instances and functions shared", () => {
    class Ledger {
      total = 1;
    }
    const cyclic: Record<string, unknown> = { name: "loop" };
    cyclic["self"] = cyclic;
    const source = {
      at: new Date(0),
      map: new Map([["k", { n: 1 }]]),
      set: new Set([1]),
      ledger: new Ledger(),
      fn: () => 1,
      cyclic,
    };
    const custom = person("a", { initialState: { custom: source } }).getInternalState()
      .custom as typeof source;
    source.map.get("k")!.n = 2;
    source.set.add(2);
    source.at.setTime(5);

    expect(custom.map.get("k")).toEqual({ n: 1 });
    expect(custom.set.size).toBe(1);
    expect(custom.at.getTime()).toBe(0);
    expect(custom.cyclic["self"]).toBe(custom.cyclic);
    expect(custom.cyclic).not.toBe(cyclic);
    expect(custom.ledger).toBe(source.ledger);
    expect(custom.fn).toBe(source.fn);
  });

  it("keeps a private fact out of the prompts of other agents and of other worlds", async () => {
    const prompts = new Map<string, string>();
    async function run(worldId: string, secretFor: string | null): Promise<void> {
      const engine = new WorldEngine({
        worldId,
        maxTicks: 2,
        llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
        adapterFactory: (config) => {
          const chat = async (messages: AgentMessage[]) => {
            const key = `${worldId}/${config.model}`;
            prompts.set(key, (prompts.get(key) ?? "") + messages.map((m) => m.content).join("\n"));
            const own = config.model === secretFor;
            return {
              content: JSON.stringify({
                actionType: "observe",
                content: "ok",
                stateUpdate: own ? { knowledge: { secret: "MARKER-77" } } : {},
              }),
            };
          };
          return { chat, chatWithTools: chat };
        },
      });
      for (const id of ["a", "b"]) {
        engine.addAgent({
          id,
          role: "person",
          name: id,
          llm: { model: id },
          alwaysThink: true,
          profile: { name: id, personality: [], goals: [] },
        });
      }
      await engine.start();
    }
    await run("first", "a");
    await run("second", null);

    expect(prompts.get("first/a")).toContain("MARKER-77");
    expect(prompts.get("first/b")).not.toContain("MARKER-77");
    expect(prompts.get("second/a")).not.toContain("MARKER-77");
    expect(prompts.get("second/b")).not.toContain("MARKER-77");
  });
});
