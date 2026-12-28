import { createReadStream } from "node:fs";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import type { AgentAction } from "../types/AgentTypes.js";

/** Keeps the single actions of a run out of memory. */
export interface ActionLog {
  /** The actions of one tick, in the order in which they took effect. */
  append(actions: readonly AgentAction[]): Promise<void>;
  read(): AsyncIterable<AgentAction>;
}

/**
 * One JSON action per line. The file belongs to one run and must not exist yet. Actions are written
 * as they are, so it can hold personal data.
 */
export class FileActionLog implements ActionLog {
  private created: Promise<void> | undefined;

  constructor(private readonly path: string) {}

  async append(actions: readonly AgentAction[]): Promise<void> {
    if (actions.length === 0) return;
    await (this.created ??= this.create());
    await appendFile(this.path, actions.map((action) => `${JSON.stringify(action)}\n`).join(""));
  }

  async *read(): AsyncIterable<AgentAction> {
    if (!this.created) return;
    await this.created;
    for await (const line of createInterface({ input: createReadStream(this.path), crlfDelay: Infinity })) {
      if (line) yield JSON.parse(line) as AgentAction;
    }
  }

  private async create(): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await writeFile(this.path, "", { flag: "wx", mode: 0o600 });
  }
}
