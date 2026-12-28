import { mkdir, open, writeFile, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import type { JournalConfig, JournalEntry, JournalEntryType, JournalManifest } from "../types/JournalTypes.js";
import type { AgentTool } from "../types/PluginTypes.js";

export const JOURNAL_FORMAT_VERSION = 2;
export const MANIFEST_FILE = "manifest.json";
export const ENTRIES_FILE = "journal.jsonl";

export interface JournalRecord {
  subject?: string | undefined;
  facts?: Record<string, unknown>;
  content?: Record<string, unknown> | undefined;
}

/**
 * Writes what happens in a run, one JSON entry per line, in a folder of its own. Entries are
 * numbered and turned into text when they are recorded, so what changes later is not in them.
 */
export class RunJournal {
  /** Undefined when nothing is written, and entries only go to `observer`. */
  readonly directory: string | undefined;
  /** Gets every entry, with its content. */
  observer: ((entry: JournalEntry) => void) | undefined;
  readonly content: "full" | "none";
  /** Values to remove from every line. */
  readonly secrets = new Set<string>();
  /** The relationships of the last entry about them, as text. */
  relationships: ReadonlyMap<string, string> = new Map();
  private file: FileHandle | undefined;
  private lines: string[] = [];
  private writing: Promise<void> | undefined;
  private failure: { cause: unknown } | undefined;
  private closed = false;
  private seq = 0;
  private tick = 0;
  private counts = new Map<string, number>();
  private readonly known = new Map<string, Map<string, string>>();
  private readonly tools = new Set<string>();

  constructor(config: JournalConfig | undefined, runId: string, content: "full" | "none", private readonly currentTick: () => number) {
    // It becomes the name of a folder.
    if (config && !/^\w[\w.-]*$/.test(runId)) {
      throw new Error(`WorldConfig.runId "${runId}" cannot name the folder of a journal: use letters, digits, ".", "_" and "-".`);
    }
    this.directory = config && join(config.directory, runId);
    this.content = config?.content ?? content;
  }

  /** Until then entries wait in memory. */
  async open(manifest: JournalManifest): Promise<void> {
    if (!this.directory) return;
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    try {
      await writeFile(join(this.directory, MANIFEST_FILE), `${this.clean(JSON.stringify(manifest, null, 2))}\n`, { flag: "wx", mode: 0o600 });
      this.file = await open(join(this.directory, ENTRIES_FILE), "ax", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      throw new Error(`There is already a journal in ${this.directory}. Every run needs its own runId.`);
    }
    this.write();
  }

  /** Returns the ID of the entry. */
  record(type: JournalEntryType, { subject, facts = {}, content }: JournalRecord = {}): string {
    const tick = this.currentTick();
    if (tick !== this.tick) {
      this.tick = tick;
      this.counts.clear();
    }
    const group = `${tick}/${subject ?? "world"}/${type}`;
    const count = this.counts.get(group) ?? 0;
    const id = `${group}/${count}`;
    if (this.closed || this.failure) return id;
    this.counts.set(group, count + 1);

    const parts = Object.keys(content ?? {}).filter((key) => content![key] !== undefined);
    const known = { seq: ++this.seq, id, type, tick, subject, at: new Date().toISOString(), facts };
    this.observer?.({ ...known, content });
    if (!this.directory) return id;
    const entry: JournalEntry = {
      ...known,
      ...(parts.length === 0 ? {} : this.content === "full" ? { content } : { omitted: parts }),
    };
    let line: string;
    try {
      line = JSON.stringify(entry);
    } catch {
      // A tool can return anything, for example an object that contains itself.
      line = JSON.stringify({ ...entry, content: undefined, omitted: parts });
    }
    this.lines.push(`${line}\n`);
    if (this.file) this.write();
    return id;
  }

  /** Records what changed since the last time, for each subject, and the subjects that are gone. */
  recordStates(type: "agent:state" | "entity:state", states: ReadonlyMap<string, Record<string, unknown>>): void {
    for (const [subject, state] of states) {
      const key = `${type}/${subject}`;
      const known = this.known.get(key) ?? new Map<string, string>();
      const changes: Record<string, unknown> = {};
      for (const name of new Set([...known.keys(), ...Object.keys(state)])) {
        const text = textOf(state[name]);
        if (text === known.get(name)) continue;
        changes[name] = state[name] ?? null;
        if (text === undefined) known.delete(name);
        else known.set(name, text);
      }
      this.known.set(key, known);
      const changed = Object.keys(changes);
      if (changed.length > 0) this.record(type, { subject, facts: { changed }, content: changes });
    }
    for (const key of this.known.keys()) {
      const subject = key.slice(type.length + 1);
      if (!key.startsWith(`${type}/`) || states.has(subject)) continue;
      this.known.delete(key);
      this.record(type, { subject, facts: { removed: true } });
    }
  }

  /** What a model is told about a tool, the first time it is offered. */
  recordTools(tools: readonly AgentTool[]): void {
    for (const { name, description, inputSchema, effect } of tools) {
      const definition = JSON.stringify([name, description, inputSchema]);
      if (this.tools.has(definition)) continue;
      this.tools.add(definition);
      this.record("tool:definition", { facts: { tool: name, effect }, content: { description, inputSchema } });
    }
  }

  /** Waits for the file. Throws if something could not be written: a journal with a hole explains nothing. */
  async flush(): Promise<void> {
    while (this.file && !this.failure && (this.writing || this.lines.length > 0)) {
      this.write();
      await this.writing;
    }
    if (this.failure) {
      const { cause } = this.failure;
      throw new Error(`The journal in ${this.directory} could not be written: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    try {
      await this.flush();
    } finally {
      await this.file?.close();
      this.file = undefined;
    }
  }

  private write(): void {
    this.writing ??= this.drain().finally(() => { this.writing = undefined; });
  }

  private async drain(): Promise<void> {
    try {
      while (this.lines.length > 0) {
        const lines = this.lines;
        this.lines = [];
        await this.file!.appendFile(this.clean(lines.join("")));
      }
    } catch (cause) {
      this.failure = { cause };
    }
  }

  clean(text: string): string {
    for (const secret of this.secrets) text = text.replaceAll(JSON.stringify(secret).slice(1, -1), "[removed]");
    return text;
  }
}

function textOf(value: unknown): string | undefined {
  try {
    return JSON.stringify(value) as string | undefined;
  } catch {
    return "[cannot be written]";
  }
}
