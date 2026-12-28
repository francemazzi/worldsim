import type { LLMResponse } from "../llm/LLMAdapter.js";
import type { JournalEntry, JournalManifest } from "../types/JournalTypes.js";
import type { ReplayConfig } from "../types/ReplayTypes.js";
import type { CrossWorldEnvelope } from "../federation/types.js";
import type { WorldIntervention } from "../types/InterventionTypes.js";
import { fingerprint, firstDifference } from "./fingerprint.js";
import { JournalReader } from "./JournalReader.js";

/** The repeated run did something that the recorded one had not done, or the other way round. */
export class ReplayMismatchError extends Error {
  override readonly name = "ReplayMismatchError";
  constructor(readonly tick: number, readonly subject: string | undefined, reason: string) {
    super(`The replay differs from the recording at tick ${tick}${subject ? `, for "${subject}"` : ""}: ${reason}`);
  }
}

/** What a model is asked: another request is another decision, and gets no recorded answer. */
export interface ModelRequest {
  model?: string | undefined;
  temperature?: number | undefined;
  maxTokens?: number | undefined;
  tools: string[];
  messages: unknown[];
}

/** An external call that was made in a tick the recorded run did not finish. */
export interface UnfinishedCall {
  agentId: string;
  tick: number;
  tool: string;
  input: unknown;
  outcome: { result: unknown } | { error: string };
}

/** Read as inputs, or checked where they are used. */
const NOT_COMPARED = new Set<JournalEntry["type"]>([
  "run:start", "run:end", "tick:start", "tick:end", "model:call", "tool:call", "embedding", "mcp:tools", "arrival", "intervention",
]);

/**
 * The recorded side of a repeated run. It answers in place of models, external tools, embeddings
 * and other worlds, and compares everything else that happens with the recording, tick by tick.
 */
export class RunReplay {
  /** Removes credentials, as in the recording. */
  clean: (text: string) => string = (text) => text;
  private entries: AsyncIterator<JournalEntry>;
  private ahead: JournalEntry | undefined;
  private tick = -1;
  private ticks = { startedAt: new Date(0) };
  /** Of this tick, not used yet, by what they answer to. */
  private readonly unused = new Map<string, JournalEntry[]>();
  private readonly vectors = new Map<string, number[]>();
  /** What happened in this tick that has no counterpart yet: positive if only in the recording. */
  private readonly balance = new Map<string, { type: string; subject: string | undefined; count: number }>();
  private failure: ReplayMismatchError | undefined;

  private constructor(
    reader: JournalReader,
    readonly manifest: JournalManifest,
    readonly until: number,
    readonly goesLive: boolean,
    readonly unfinished: UnfinishedCall[],
  ) {
    this.entries = reader.entries()[Symbol.asyncIterator]();
  }

  static async open({ from, untilTick, then = "stop" }: ReplayConfig): Promise<RunReplay> {
    const reader = await JournalReader.open(from);
    if (reader.manifest.content !== "full") {
      throw new Error(
        `The run in ${from} was recorded without texts and values, so it cannot be repeated. JournalReader.ticks() tells what is known about it.`,
      );
    }
    let last = -1;
    let unfinished: UnfinishedCall[] = [];
    for await (const { type, tick, subject, facts, content = {} } of reader.entries()) {
      if (type === "tick:end") {
        last = tick;
        unfinished = [];
      } else if (type === "tick:start" && tick === 1) {
        last = 0;
      } else if (type === "tool:call" && facts["effect"] === "external") {
        const outcome = facts["failed"] ? { error: String(content["error"]) } : { result: content["result"] };
        unfinished.push({ agentId: subject ?? "", tick, tool: String(facts["tool"]), input: content["input"], outcome });
      }
    }
    if (last < 0) throw new Error(`The run in ${from} did not reach its first tick: there is nothing to repeat.`);
    if (untilTick !== undefined && !(Number.isInteger(untilTick) && untilTick >= 0 && untilTick <= last)) {
      throw new Error(`WorldConfig.replay.untilTick is ${untilTick}, and the run in ${from} has complete ticks from 0 to ${last}.`);
    }
    const until = untilTick ?? last;
    return new RunReplay(reader, reader.manifest, until, then === "live", until === last ? unfinished : []);
  }

  /** The world is still repeating the recording. */
  get active(): boolean {
    return this.tick <= this.until;
  }

  /** When the current tick started in the recorded run. */
  get startedAt(): Date {
    return this.ticks.startedAt;
  }

  /** Reads what was recorded for a tick. */
  async begin(tick: number): Promise<void> {
    this.tick = tick;
    this.unused.clear();
    this.balance.clear();
    if (!this.active) {
      this.vectors.clear();
      await this.entries.return?.();
      return;
    }
    for (;;) {
      const entry = this.ahead ?? (await this.entries.next()).value as JournalEntry | undefined;
      this.ahead = entry;
      if (!entry || entry.tick > tick) return;
      this.ahead = undefined;
      this.take(entry);
      // What follows the last tick is the closing of the recorded run, such as stopping its agents.
      if (tick === this.until && entry.type === "tick:end") return;
    }
  }

  private take(entry: JournalEntry): void {
    const { type, subject, facts, content = {} } = entry;
    if (!NOT_COMPARED.has(type)) {
      if (type === "event" && String(facts["event"]).startsWith("tool:")) {
        this.keep(["tool-event", (content["payload"] as { key?: unknown } | undefined)?.key], entry);
      }
      if (type === "departure") this.keep(["departure", facts["messageId"]], entry);
      return this.count(entry, 1);
    }
    if (type === "run:start" || type === "tick:start") {
      this.ticks = { startedAt: new Date(String(facts["startedAt"] ?? this.manifest.startedAt)) };
    } else if (type === "embedding") {
      this.vectors.set(String(content["text"]), decodeVector(String(content["vector"])));
    } else if (type === "model:call") {
      const { model, temperature, maxTokens, tools } = facts;
      this.keep(["model", subject, fingerprint({ model, temperature, maxTokens, tools, messages: content["messages"] })], entry);
    } else if (type === "tool:call") {
      this.keep(["tool", subject, facts["tool"], fingerprint(content["input"])], entry);
    } else if (type === "mcp:tools") {
      this.keep(["mcp", subject, facts["server"]], entry);
    } else if (type === "arrival" || type === "intervention") {
      this.keep([type], entry);
    }
  }

  private keep(key: unknown[], entry: JournalEntry): void {
    const name = JSON.stringify(key);
    this.unused.set(name, [...this.unused.get(name) ?? [], entry]);
  }

  private use(...key: unknown[]): JournalEntry | undefined {
    return this.unused.get(JSON.stringify(key))?.shift();
  }

  /** The recorded answer to the same request. The recorded error is thrown again. */
  answer(agentId: string, request: ModelRequest): { response: LLMResponse; durationMs: number } {
    const now = this.clean(fingerprint(request));
    const entry = this.use("model", agentId, now);
    if (!entry) return this.fail(agentId, `the model is asked something else. ${this.compareWithNext(agentId, now)}`);
    const { facts, content = {} } = entry;
    if (facts["failed"]) throw new Error(String(content["error"]));
    return {
      response: { ...content["answer"] as LLMResponse, usage: facts["usage"] as LLMResponse["usage"], cached: facts["cached"] === true },
      durationMs: Number(facts["durationMs"]),
    };
  }

  private compareWithNext(agentId: string, now: string): string {
    const prefix = JSON.stringify(["model", agentId]).slice(0, -1);
    const next = [...this.unused].find(([key, entries]) => key.startsWith(`${prefix},`) && entries.length > 0);
    if (!next) return "The recording has no more requests of this agent in this tick.";
    const difference = firstDifference((JSON.parse(next[0]) as string[])[2]!, now);
    return `Recorded: ${difference.recorded} Now: ${difference.now}`;
  }

  /** What a tool did in the recorded run. */
  toolCall(agentId: string, tool: string, input: unknown): { result?: unknown; error?: string } {
    const entry = this.use("tool", agentId || undefined, tool, this.clean(fingerprint(input)));
    if (!entry) return this.fail(agentId, `the tool "${tool}" is called with another input, or once more.`);
    const { facts, content = {}, omitted } = entry;
    if (facts["failed"]) return { error: String(content["error"]) };
    if (omitted) return this.fail(agentId, `the result of the tool "${tool}" could not be written in the recording.`);
    return { result: content["result"] };
  }

  /**
   * What was logged about a call outside, if anything: that it was not made again, or that nobody
   * knows how it ended. With fewer entries than calls, the first ones had nothing to log.
   */
  toolEvent(agentId: string, tool: string, input: unknown, key: string): { type: string; payload: unknown } | undefined {
    const callsLeft = this.unused.get(JSON.stringify(["tool", agentId || undefined, tool, this.clean(fingerprint(input))]))?.length ?? 0;
    const events = this.unused.get(JSON.stringify(["tool-event", key]));
    if (!events || events.length <= callsLeft) return undefined;
    const { facts, content } = events.shift()!;
    return { type: String(facts["event"]), payload: content?.["payload"] };
  }

  /** For a tool that runs again: it has to give what it gave then. */
  checkResult(agentId: string, tool: string, recorded: { result?: unknown; error?: string }, now: { result?: unknown; error?: string }): void {
    const [before, after] = [fingerprint(recorded), this.clean(fingerprint(now))];
    if (before === after) return;
    const difference = firstDifference(before, after);
    this.fail(agentId, `the tool "${tool}" gives another result. If it looks outside the simulated world it needs effect "external", `
      + `and if it throws dice it needs worldRandom(). Recorded: ${difference.recorded} Now: ${difference.now}`);
  }

  mcpTools(agentId: string, server: string): unknown {
    return this.use("mcp", agentId, server)?.content?.["tools"];
  }

  embedding(text: string): number[] {
    return this.vectors.get(this.clean(text)) ?? this.fail(undefined, `the embedding of a new text is needed: "${text.slice(0, 80)}".`);
  }

  /** The past of a resumed run has the IDs of the run in which it was lived. */
  envelopeId(messageId: string): string | undefined {
    return (this.use("departure", messageId)?.content?.["envelope"] as CrossWorldEnvelope | undefined)?.id;
  }

  arrivals(): CrossWorldEnvelope[] {
    return (this.unused.get('["arrival"]') ?? []).map(({ content }) => content!["envelope"] as CrossWorldEnvelope);
  }

  interventions(): Array<WorldIntervention & { atTick: number }> {
    return (this.unused.get('["intervention"]') ?? []).map(({ content }) => content!["intervention"] as WorldIntervention & { atTick: number });
  }

  /** Something happened in the repeated run. */
  observe(entry: JournalEntry): void {
    if (this.active && !NOT_COMPARED.has(entry.type)) this.count(entry, -1);
  }

  private count({ type, subject, facts, content }: JournalEntry, by: 1 | -1): void {
    // The sequence also counts what is logged while agents think at the same time. Nothing depends on it.
    const key = this.clean(fingerprint([type, subject, facts, content])).replace(/"tickSequence":\d+,?/g, "");
    const count = (this.balance.get(key)?.count ?? 0) + by;
    if (count === 0) this.balance.delete(key);
    else this.balance.set(key, { type, subject, count });
  }

  /** Remembers the first difference and throws it. An agent may survive the error, the run does not. */
  private fail(subject: string | undefined, reason: string): never {
    this.failure ??= new ReplayMismatchError(this.tick, subject, reason);
    throw this.failure;
  }

  /** Throws the first difference found so far. */
  check(): void {
    if (this.failure) throw this.failure;
  }

  /** At the end of a tick: nothing may be missing or left over. */
  finish(): void {
    this.check();
    if (!this.active) return;
    for (const entry of [...this.unused.values()].flat()) {
      if (entry.type === "model:call") this.fail(entry.subject, "the recorded run asked the model once more.");
      if (entry.type === "tool:call") this.fail(entry.subject, `the recorded run called the tool "${String(entry.facts["tool"])}" once more.`);
    }
    const different = [...this.balance];
    const recorded = different.find(([, { count }]) => count > 0);
    const [key, { type, subject }] = recorded ?? different[0] ?? ["", {}] as [string, { type?: string; subject?: string }];
    if (!type) return;
    const now = recorded && different.find(([, other]) => other.count < 0 && other.type === type && other.subject === subject);
    if (now) {
      const difference = firstDifference(key, now[0]);
      this.fail(subject, `another "${type}". Recorded: ${difference.recorded} Now: ${difference.now}`);
    }
    this.fail(subject, `${recorded ? "only the recording has" : "the recording does not have"} this "${type}": ${key.slice(0, 300)}`);
  }
}

/** Numbers of 4 bytes: vector databases keep no more than that, and text would take three times as much room. */
export function encodeVector(vector: Float32Array): string {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength).toString("base64");
}

function decodeVector(text: string): number[] {
  const bytes = Uint8Array.from(Buffer.from(text, "base64"));
  return [...new Float32Array(bytes.buffer)];
}
