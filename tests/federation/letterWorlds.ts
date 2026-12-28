import { join } from "node:path";
import { InMemoryMemoryStore, WorldEngine } from "../../src/index.js";
import type { AgentMessage, CrossWorldEnvelope, FederationTransport, LLMResponse, WorldConfig, WorldSimPlugin } from "../../src/index.js";
import { entriesOf } from "../replay/helpers.js";

/** Two worlds that write to each other, with their journals in the folder that `directory` gives. */
export function letterWorlds(directory: () => string) {
  const runOf = (runId: string) => join(directory(), runId);
  /** What a world waits for at the start of its next tick. */
  const gates = new Map<WorldEngine, () => Promise<void>>();
  const PEOPLE: Record<string, string> = { roma: "ada", firenze: "bruno" };

  /** One person, who writes a letter to the other world at each tick. */
  function world(worldId: "roma" | "firenze", runId: string, transport: FederationTransport, config: Partial<WorldConfig> = {}, plugin?: WorldSimPlugin): WorldEngine {
    const other = worldId === "roma" ? "firenze" : "roma";
    const chat = async (messages: AgentMessage[]): Promise<LLMResponse> => messages.at(-1)!.role === "tool"
      ? { content: '{"actionType":"observe"}' }
      : { content: "", toolCalls: [{ id: "1", name: "send_cross_world_message", arguments: { targetAgent: `${other}:${PEOPLE[other]}`, channel: "sms", content: `${worldId} ${engine.getContext().tickCount}` } }] };
    const engine: WorldEngine = new WorldEngine({
      worldId, runId, llm: { baseURL: "http://unused.invalid", apiKey: "unused", model: "m" }, adapterFactory: () => ({ chat, chatWithTools: chat }),
      memoryStore: new InMemoryMemoryStore(), journal: { directory: directory() },
      federation: { worldNode: { worldId, displayName: worldId, capabilities: ["messaging"] }, transport, peers: [other] },
      ...config,
    });
    engine.addAgent({ id: PEOPLE[worldId]!, name: PEOPLE[worldId]!, role: "person", initiativeInterval: 1, iterationsPerTick: 1 });
    if (plugin) engine.use(plugin);
    engine.use({ name: "gate", version: "1", onWorldTick: async () => {
      const gate = gates.get(engine);
      gates.delete(engine);
      await gate?.();
    } });
    // One tick for each start() or resume(), so that nothing depends on which world is faster.
    engine.on("tick", () => { void engine.pause(); });
    return engine;
  }

  /** Nobody writes before everybody listens: a letter to a world that is still starting would be lost. */
  async function startTogether(...engines: WorldEngine[]): Promise<void> {
    let missing = engines.length;
    let open!: () => void;
    const allListen = new Promise<void>((resolve) => { open = resolve; });
    for (const engine of engines) {
      gates.set(engine, () => {
        if (--missing === 0) open();
        return allListen;
      });
    }
    await Promise.all(engines.map((engine) => engine.start()));
  }

  /** They start at the same time and take turns, each up to its own tick. */
  async function run(...worlds: Array<[engine: WorldEngine, ticks: number]>): Promise<void> {
    await startTogether(...worlds.map(([engine]) => engine));
    for (let tick = 2; tick <= Math.max(...worlds.map(([, ticks]) => ticks)); tick++) {
      for (const [engine, ticks] of worlds) if (tick <= ticks) await engine.resume();
    }
    await Promise.all(worlds.map(([engine]) => engine.stop()));
  }

  async function letters(run: string, type: "arrival" | "departure"): Promise<string[]> {
    return (await entriesOf(runOf(run))).filter((entry) => entry.type === type)
      .map(({ content }) => (content!["envelope"] as CrossWorldEnvelope<{ content: string }>).payload.content);
  }
  const textOf = ({ payload }: CrossWorldEnvelope) => (payload as { content: string }).content;
  const from = (worldId: string, ticks: number) => Array.from({ length: ticks }, (_, i) => `${worldId} ${i + 1}`);
  const starting = (engines: WorldEngine[]) => Promise.allSettled(engines.map((engine) => engine.start()));

  return { runOf, world, startTogether, run, letters, textOf, from, starting };
}
