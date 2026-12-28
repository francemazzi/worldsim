import { resolve } from "node:path";
import type { AgentMessage, AgentTool, LLMResponse, WorldConfig } from "../src/index.js";

/**
 * What waiting for each other costs, with a mocked model.
 * Usage: npx tsx benchmarks/twoPhase.ts [another checkout to measure instead of this one]
 */
interface Row {
  agents: number;
  maxConcurrentAgents: number;
  /** Shortest and longest answer, in ms. Most are short. */
  latency: [number, number];
  writes: number;
}
const TICKS = 6;
const REPEATS = 3;
const ROWS: Row[] = [
  { agents: 200, maxConcurrentAgents: 100, latency: [0, 0], writes: 0 },
  { agents: 200, maxConcurrentAgents: 100, latency: [0, 0], writes: 2 },
  { agents: 50, maxConcurrentAgents: 100, latency: [50, 400], writes: 0 },
  { agents: 50, maxConcurrentAgents: 100, latency: [50, 400], writes: 2 },
  { agents: 50, maxConcurrentAgents: 10, latency: [50, 400], writes: 2 },
];

async function msPerTick({ agents, maxConcurrentAgents, latency: [min, max], writes }: Row): Promise<number> {
  const { WorldEngine } = await import(`${resolve(process.argv[2] ?? ".")}/src/index.ts`) as typeof import("../src/index.js");
  let seed = 1;
  const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const chat = async (messages: AgentMessage[]): Promise<LLMResponse> => {
    if (max > 0) await new Promise((done) => setTimeout(done, min + random() ** 3 * (max - min)));
    const written = messages.filter(({ role }) => role === "tool").length;
    return written < writes
      ? { content: "", toolCalls: [{ id: String(written), name: "write", arguments: {} }] }
      : { content: '{"actionType":"speak","content":"hello"}' };
  };
  const write: AgentTool = { name: "write", description: "", effect: "simulated-write", inputSchema: { type: "object" }, execute: async () => "ok" };
  const config: WorldConfig = {
    worldId: "bench", maxTicks: TICKS, maxConcurrentAgents, defaultBroadcastRadius: 0.05,
    llm: { baseURL: "http://unused.test", apiKey: "unused", model: "mock" }, adapterFactory: () => ({ chat, chatWithTools: chat }),
  };
  const engine = new WorldEngine(config);
  engine.use({ name: "bench", version: "1", tools: [write] });
  for (let i = 0; i < agents; i++) {
    engine.addAgent({ id: `a${i}`, role: "person", name: `A${i}`, iterationsPerTick: 1, alwaysThink: true });
    engine.getLocationIndex().update(`a${i}`, { latitude: 45 + i * 0.0004, longitude: 9 });
  }
  const startedAt = performance.now();
  await engine.start();
  return (performance.now() - startedAt) / TICKS;
}

async function main(): Promise<void> {
  console.warn = () => {};
  const table = [];
  for (const row of ROWS) {
    const times: number[] = [];
    for (let i = 0; i < REPEATS; i++) times.push(await msPerTick(row));
    times.sort((a, b) => a - b);
    table.push({ ...row, latency: row.latency.join("-"), "ms per tick": Math.round(times[1]!), range: `${Math.round(times[0]!)}-${Math.round(times[2]!)}` });
  }
  console.table(table);
}

void main();
