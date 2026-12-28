/**
 * Time and memory of the report alone: a made-up run goes through the hooks of the plugin, without
 * an engine loop and without a model.
 *
 *   npx tsx benchmarks/report.ts [--agents=1000] [--ticks=1000] [--action-log]
 */
import { mkdtempSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { FileActionLog, InMemoryGraphStore, reportGeneratorPlugin, WorldEngine } from "../src/index.js";
import type { AgentAction } from "../src/index.js";

const ACTION_TYPES = ["speak", "observe", "tool_call", "perceive"] as const;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      agents: { type: "string", default: "1000" },
      ticks: { type: "string", default: "1000" },
      "action-log": { type: "boolean", default: false },
    },
  });
  const [size, ticks] = [Number(values.agents), Number(values.ticks)];
  const folder = mkdtempSync(join(tmpdir(), "worldsim-report-"));
  const graphStore = new InMemoryGraphStore();
  const engine = new WorldEngine({ maxTicks: ticks, graphStore, llm: { baseURL: "http://unused.test", apiKey: "unused", model: "m" } });
  for (let i = 0; i < size; i++) {
    engine.addAgent({ id: `agent-${i}`, role: "person", name: `Agent ${i}` });
    for (let j = 1; j <= 5; j++) {
      await graphStore.addRelationship({ from: `agent-${i}`, to: `agent-${(i + j) % size}`, type: "knows", strength: 0.5, since: 0 });
    }
  }
  const { plugin, getReport } = reportGeneratorPlugin({
    engine, ...(values["action-log"] ? { actionLog: new FileActionLog(join(folder, "actions.jsonl")) } : {}),
  });
  const context = { worldId: "benchmark", tickCount: ticks, startedAt: new Date(), metadata: {} };

  let peakHeap = 0;
  const started = performance.now();
  for (let tick = 1; tick <= ticks; tick++) {
    await plugin.onWorldTick!(tick, context);
    for (let i = 0; i < size; i++) {
      const action: AgentAction = {
        agentId: `agent-${i}`, tick, actionType: ACTION_TYPES[(i + tick) % ACTION_TYPES.length]!,
        payload: { content: `The well of district ${i % 7} is low at tick ${tick}, what do we do?`, target: `agent-${(i + 1) % size}` },
        metadata: { tickSequence: i, simulatedAtOffsetMs: (i * 37) % 1000 },
      };
      await plugin.afterCommit!(action, context);
    }
    // One relationship in ten changes.
    for (let i = tick % 2; i < size; i += 2) {
      await graphStore.updateRelationship(`agent-${i}`, `agent-${(i + 1) % size}`, "knows", { strength: (tick % 10) / 10, lastInteraction: tick });
    }
    await plugin.afterTick!(tick, context);
    peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
  }
  const collected = performance.now();
  await plugin.onWorldStop!(context, []);
  const built = performance.now();
  peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);

  console.log(JSON.stringify({
    agents: size, ticks, actions: getReport()!.summary.totalActions, actionLog: values["action-log"],
    collectSeconds: Number(((collected - started) / 1000).toFixed(1)),
    buildSeconds: Number(((built - collected) / 1000).toFixed(1)),
    peakHeapMB: Math.round(peakHeap / 1024 ** 2),
    peakRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
    cpu: cpus()[0]?.model, node: process.version,
  }));
  rmSync(folder, { recursive: true, force: true });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
