import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { JournalEntry, JournalManifest } from "../types/JournalTypes.js";
import type { RecordedTick } from "../types/ReplayTypes.js";
import { recordedTicks } from "./recordedTicks.js";
import { ENTRIES_FILE, JOURNAL_FORMAT_VERSION, MANIFEST_FILE } from "./RunJournal.js";

/** Reads the journal of one run, without loading all of it. */
export class JournalReader {
  /** After reading all the entries: the last one was cut, as after a crash. */
  truncated = false;
  /** After reading all the entries: the run reached its end. */
  complete = false;

  private constructor(private readonly directory: string, readonly manifest: JournalManifest) {}

  static async open(runDirectory: string): Promise<JournalReader> {
    const manifest = JSON.parse(await readFile(join(runDirectory, MANIFEST_FILE), "utf8")) as JournalManifest;
    if (manifest.formatVersion !== JOURNAL_FORMAT_VERSION) {
      throw new Error(`The journal in ${runDirectory} has format ${manifest.formatVersion}, and this version reads format ${JOURNAL_FORMAT_VERSION}.`);
    }
    return new JournalReader(runDirectory, manifest);
  }

  /**
   * The state of the world at the end of each tick, as far as it was recorded. Nothing is executed,
   * and a run recorded without texts and values says so in `omitted`.
   */
  ticks(): AsyncIterable<RecordedTick> {
    return recordedTicks(this.entries());
  }

  /** In order. Throws at a damaged or missing entry, except for a cut one at the end. */
  async *entries(): AsyncIterable<JournalEntry> {
    this.truncated = false;
    this.complete = false;
    const input = createReadStream(join(this.directory, ENTRIES_FILE));
    let seq = 0;
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (this.truncated) throw new Error(`Entry ${seq + 1} of the journal in ${this.directory} is damaged.`);
      let entry: JournalEntry;
      try {
        entry = JSON.parse(line) as JournalEntry;
      } catch {
        this.truncated = true;
        continue;
      }
      if (entry.seq !== seq + 1) {
        throw new Error(`The journal in ${this.directory} goes from entry ${seq} to entry ${entry.seq}.`);
      }
      seq = entry.seq;
      this.complete = entry.type === "run:end";
      yield entry;
    }
  }
}
