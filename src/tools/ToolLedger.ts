import { mkdir, open, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { ToolCallRecord, ToolLedger } from "../types/ToolTypes.js";

export class InMemoryToolLedger implements ToolLedger {
  private readonly records = new Map<string, ToolCallRecord>();

  async get(key: string): Promise<ToolCallRecord | undefined> {
    return this.records.get(key);
  }

  async save(record: ToolCallRecord): Promise<void> {
    this.records.set(record.key, record);
  }
}

/**
 * A ledger in a file, one JSON record per line. The last line of a key counts. Results are stored
 * as they are, so the file can hold personal data. One process at a time may use it.
 */
export class FileToolLedger implements ToolLedger {
  private records: Promise<Map<string, ToolCallRecord>> | undefined;
  private lastWrite: Promise<void> = Promise.resolve();

  constructor(private readonly path: string) {}

  async get(key: string): Promise<ToolCallRecord | undefined> {
    return (await this.load()).get(key);
  }

  async save(record: ToolCallRecord): Promise<void> {
    const records = await this.load();
    const line = `${JSON.stringify(record)}\n`;
    const write = this.lastWrite.then(() => this.append(line));
    this.lastWrite = write.catch(() => {});
    await write;
    records.set(record.key, JSON.parse(line) as ToolCallRecord);
  }

  private async append(line: string): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    const file = await open(this.path, "a", 0o600);
    try {
      await file.write(line);
      await file.sync();
    } finally {
      await file.close();
    }
  }

  private load(): Promise<Map<string, ToolCallRecord>> {
    this.records ??= this.read();
    return this.records;
  }

  private async read(): Promise<Map<string, ToolCallRecord>> {
    let text = "";
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const lines = text.split("\n");
    // A crash can cut the last line. The next record must not end up on the same one.
    const cut = lines.pop();
    if (cut) await this.append("\n");
    const records = lines.filter((line) => line.trim()).flatMap((line, i) => {
      try {
        return [JSON.parse(line) as ToolCallRecord];
      } catch {
        // If it announced a call, the call was not made. If it was an outcome, the call stays `started`.
        console.warn(`[FileToolLedger] Line ${i + 1} of ${this.path} is incomplete and was skipped.`);
        return [];
      }
    });
    return new Map(records.map((record) => [record.key, record]));
  }
}
