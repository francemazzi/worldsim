import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { measureOfflineRun, percentile } from "./helpers.js";
import { BASE, createWorld, SpeakingModel, type Workload } from "./profiles.js";

/** What the run journal costs, on the worlds of the `mock` profile. Usage: npx tsx benchmarks/journal.ts */
const REPEATS = 3;
const WORLDS: Record<string, Partial<Workload>> = {
  "200 agents": {},
  "200 agents, 50 memories": { history: 50 },
  "1,000 agents": { agents: 1000, ticks: 10 },
};

async function measure(workload: Workload, content?: "full" | "none"): Promise<{ msPerTick: number; bytes: number }> {
  const directory = mkdtempSync(join(tmpdir(), "worldsim-journal-"));
  try {
    const engine = await createWorld(workload, new SpeakingModel(workload.speakShare), content && { journal: { directory, content } });
    const { tickTimesMs } = await measureOfflineRun(engine);
    return {
      msPerTick: percentile(tickTimesMs, 50),
      bytes: content ? statSync(join(directory, engine.getRunId(), "journal.jsonl")).size : 0,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const rows: Record<string, Record<string, number | string>> = {};
  for (const [name, change] of Object.entries(WORLDS)) {
    const workload = { ...BASE.mock, ...change };
    // In turns, so that what slows the machine down slows down all three.
    const runs = { off: [], none: [], full: [] } as Record<"off" | "none" | "full", Awaited<ReturnType<typeof measure>>[]>;
    for (let i = 0; i < REPEATS; i++) {
      runs.off.push(await measure(workload));
      runs.none.push(await measure(workload, "none"));
      runs.full.push(await measure(workload, "full"));
    }
    for (const [mode, results] of Object.entries(runs)) {
      const times = results.map(({ msPerTick }) => msPerTick.toFixed(1));
      rows[`${name}, ${mode}`] = {
        "ms per tick (median of each run)": times.join(" / "),
        "KB per agent and tick": Number((results[0]!.bytes / 1000 / workload.agents / workload.ticks).toFixed(2)),
      };
    }
  }
  console.table(rows);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
