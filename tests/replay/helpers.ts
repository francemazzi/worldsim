import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, vi } from "vitest";
import { JournalReader } from "../../src/index.js";
import type { JournalEntry, RecordedTick, WorldConfig } from "../../src/index.js";
import { fingerprint } from "../../src/journal/fingerprint.js";
import type { VillageOptions } from "./village.js";

/** A folder for the journals of one test. */
export function useDirectory(): () => string {
  let directory = "";
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "replay-"));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });
  return () => directory;
}

export async function entriesOf(run: string): Promise<JournalEntry[]> {
  const entries: JournalEntry[] = [];
  for await (const entry of (await JournalReader.open(run)).entries()) entries.push(entry);
  return entries;
}

export async function ticksOf(run: string): Promise<RecordedTick[]> {
  const ticks: RecordedTick[] = [];
  for await (const tick of (await JournalReader.open(run)).ticks()) ticks.push(tick);
  return ticks;
}

/** For runs that started at different times: the same value without the dates of the computer. */
export function withoutDates<T>(value: T): T {
  return JSON.parse(JSON.stringify(value).replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<date>")) as T;
}

/** All that happened, tick by tick: prompts, answers, tools, messages, states. Without times and without the order of parallel calls. */
export function happened(entries: JournalEntry[], from = 0, to = Infinity): string[] {
  return entries.filter(({ type, tick }) => !type.startsWith("run:") && tick >= from && tick <= to)
    .map(({ type, tick, subject, facts: { durationMs: _duration, startedAt: _startedAt, ...facts }, content }) =>
      fingerprint([tick, type, subject, facts, content])
        // Dates come from the start of the tick, and memories are saved with the ID of their run.
        .replace(/"tickSequence":\d+,?/g, "")
        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<date>"))
    .sort();
}

/** Runs the village in another process, and gives what it called outside. */
export async function runElsewhere(config: Partial<WorldConfig>, options: VillageOptions = {}): Promise<{ models: number; embeddings: number; calls: Array<{ tick: number }> }> {
  const script = fileURLToPath(new URL("./runVillage.ts", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", script, JSON.stringify([config, options])]);
  return JSON.parse(stdout.trim().split("\n").at(-1)!) as { models: number; embeddings: number; calls: Array<{ tick: number }> };
}
