import { describe, expect, it } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { AgentConfig } from "../../src/types/AgentTypes.js";
import type { WorldEvent } from "../../src/types/WorldTypes.js";
import { InMemoryMemoryStore } from "../helpers/InMemoryMemoryStore.js";
import { InMemoryPersistenceStore } from "../helpers/InMemoryPersistenceStore.js";
import { promptRecorder, ticksWith } from "../helpers/promptRecorder.js";

async function run(
  agent: Partial<AgentConfig> = {},
  memoryStore = new InMemoryMemoryStore(),
): Promise<{ ticks: (marker: string) => number[]; events: readonly WorldEvent[] }> {
  const persistenceStore = new InMemoryPersistenceStore();
  for (const [worldId, summary] of [["here", "THE WELL IS DRY"], ["elsewhere", "THE BRIDGE IS SHUT"]] as const) {
    await persistenceStore.saveKnowledge({
      id: worldId, agentId: "ada", worldId, summary,
      sourceMemoryIds: [], importance: 1, category: "general",
      createdAt: new Date(),
    });
  }
  const { prompts, adapterFactory } = promptRecorder();
  const engine = new WorldEngine({
    worldId: "here",
    maxTicks: 2,
    llm: { baseURL: "http://localhost", apiKey: "test", model: "test" },
    adapterFactory,
    memoryStore,
    persistenceStore,
  });
  engine.addAgent({
    id: "ada", role: "person", name: "Ada", alwaysThink: true,
    profile: { name: "Ada", personality: ["calm"], goals: ["learn"] },
    ...agent,
  });
  await engine.start();
  return { ticks: (marker) => ticksWith(prompts, marker), events: engine.getEventLog() };
}

describe("persisted knowledge in the prompt", () => {
  it("reaches the model, for the right world only", async () => {
    const { ticks } = await run();
    expect(ticks("THE WELL IS DRY")).toEqual([1, 2]);
    expect(ticks("THE BRIDGE IS SHUT")).toEqual([]);
  });

  it("is left out in degraded mode", async () => {
    const { ticks } = await run({ llmTier: "light" });
    expect(ticks("Tick")).toEqual([1, 2]);
    expect(ticks("THE WELL IS DRY")).toEqual([]);
  });

  it("logs a memory that could not be saved", async () => {
    const broken = new InMemoryMemoryStore();
    broken.saveBatch = async () => { throw new Error("disk full"); };
    const { events } = await run({}, broken);
    const failures = events.filter((e) => e.type === "memory:write-failed");
    expect(failures).toHaveLength(2);
    expect(failures[0]!.payload).toMatchObject({ errors: ["disk full"] });
    expect(events.some((e) => e.type === "agent:error")).toBe(false);
  });
});
