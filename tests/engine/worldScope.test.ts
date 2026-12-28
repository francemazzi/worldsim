import { describe, expect, it } from "vitest";
import { InMemoryMemoryStore, WorldEngine, worldNow, worldRandom } from "../../src/index.js";
import type { AgentMessage, AgentTool, LLMResponse } from "../../src/index.js";
import { createMessageId } from "../../src/messaging/MessageBus.js";
import { asPart, createRecordId, createWorldId, createWorldScope, inWorld, startTick } from "../../src/engine/worldScope.js";

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Agents that draw lots, twice at the same time, with a model that takes a different time at each run. */
async function run(options: { seed?: string; runId?: string } = {}) {
  const drawn: Record<string, unknown[]> = {};
  const memoryStore = new InMemoryMemoryStore();
  const lot: AgentTool = {
    name: "draw_lots", description: "", effect: "read", inputSchema: { type: "object" },
    execute: async (_input, ctx) => {
      await pause(Math.random() * 4);
      (drawn[`${ctx.tickCount}/${String(ctx.metadata["currentAgentId"])}`] ??= []).push([worldRandom(), createMessageId()]);
      return "drawn";
    },
  };
  const chat = async (messages: AgentMessage[]): Promise<LLMResponse> => {
    await pause(Math.random() * 4);
    return messages.at(-1)!.role === "tool"
      ? { content: '{"actionType":"speak","content":"done"}' }
      : { content: "", toolCalls: ["1", "2"].map((id) => ({ id, name: "draw_lots", arguments: { id } })) };
  };
  const engine = new WorldEngine({
    worldId: "village", maxTicks: 2, memoryStore, ...options,
    llm: { baseURL: "http://unused.test", apiKey: "unused", model: "mock" }, adapterFactory: () => ({ chat, chatWithTools: chat }),
  });
  engine.use({ name: "lots", version: "1", tools: [lot] });
  for (const id of ["ada", "bruno", "carla"]) engine.addAgent({ id, role: "person", name: id, iterationsPerTick: 1, alwaysThink: true });
  await engine.start();
  // Which of the two calls of a turn ends first is up to the network.
  for (const draws of Object.values(drawn)) draws.sort();
  return { drawn, engine, memories: await memoryStore.getRecent("ada", 10) };
}

describe("IDs, dates and draws of a world", () => {
  it("are the same when the run is repeated, whoever is faster", async () => {
    const [first, second, third] = await Promise.all([run(), run(), run({ seed: "another" })]);
    expect(Object.keys(first.drawn)).toHaveLength(6);
    expect(new Set(Object.values(first.drawn).flat().map((draw) => JSON.stringify(draw))).size).toBe(12);
    expect(second.drawn).toEqual(first.drawn);
    expect(third.drawn).not.toEqual(first.drawn);
  });

  it("tell apart what different runs save in the same store", async () => {
    const [first, second] = await Promise.all([run({ runId: "one" }), run({ runId: "two" })]);
    const ids = [...first.memories, ...second.memories].map(({ id }) => id);
    expect(ids.length).toBeGreaterThan(3);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("one/memory-1-ada-0");
  });

  it("follow the tick and the agent", () => {
    const scope = createWorldScope("run", "seed");
    inWorld(scope, () => {
      startTick(scope, 3, new Date("2027-01-01T08:00:00Z"));
      expect([createWorldId("msg"), createWorldId("msg"), asPart("ada", () => createWorldId("msg"))]).toEqual(["msg-3-0", "msg-3-1", "msg-3-ada-0"]);
      expect([worldNow(), worldNow()].map((date) => date.toISOString())).toEqual(["2027-01-01T08:00:00.000Z", "2027-01-01T08:00:00.001Z"]);
      expect(createRecordId("memory")).toBe("run/memory-3-0");
      const draws = Array.from({ length: 1000 }, worldRandom);
      expect(Math.min(...draws)).toBeGreaterThanOrEqual(0);
      expect(Math.max(...draws)).toBeLessThan(1);
      expect(draws.reduce((sum, draw) => sum + draw) / 1000).toBeCloseTo(0.5, 1);
      startTick(scope, 4, new Date());
      expect(createWorldId("msg")).toBe("msg-4-0");
    });
  });

  it("depend on the clock and on chance outside a running world", () => {
    expect(createMessageId()).not.toBe(createMessageId());
    expect(createRecordId("memory")).toMatch(/^[\w-]{36}$/);
    expect(Math.abs(worldNow().getTime() - Date.now())).toBeLessThan(1000);
    expect(worldRandom()).not.toBe(worldRandom());
  });
});
