import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";

export const DEFAULT_SEED = "worldsim";

/** What IDs, times and draws of one world are derived from. */
export interface WorldScope {
  runId: string;
  seed: string;
  tick: number;
  /** When the tick started. */
  startedAt: Date;
  /** Of this tick, for each part of the world and kind of value. */
  counts: Map<string, number>;
}

export function createWorldScope(runId: string, seed: string): WorldScope {
  return { runId, seed, tick: 0, startedAt: new Date(), counts: new Map() };
}

export function startTick(scope: WorldScope, tick: number, startedAt: Date): void {
  scope.tick = tick;
  scope.startedAt = startedAt;
  scope.counts.clear();
}

const storage = new AsyncLocalStorage<{ scope: WorldScope; part: string }>();
let outside = 0;

/** What `work` creates, also in the functions it calls, belongs to this world. */
export function inWorld<T>(scope: WorldScope, work: () => T): T {
  return storage.run({ scope, part: "" }, work);
}

/**
 * Counts what `work` creates apart from the rest. Parts of a tick that run at the same time need it:
 * a shared count would depend on which one is faster.
 */
export function asPart<T>(name: string, work: () => T): T {
  const current = storage.getStore();
  if (!current) return work();
  return storage.run({ scope: current.scope, part: current.part ? `${current.part}.${name}` : name }, work);
}

/** Like {@link asPart}, for work that the same part can do several times at once. */
export function asNumberedPart<T>(name: string, work: () => T): T {
  return asPart(`${name}${next(name)?.count ?? 0}`, work);
}

/** `work` will belong to the part that is current now, whoever calls it. */
export function boundToPart<T>(work: () => T): () => T {
  return AsyncLocalStorage.bind(work);
}

function next(kind: string): { scope: WorldScope; part: string; count: number } | undefined {
  const current = storage.getStore();
  if (!current) return undefined;
  const { scope, part } = current;
  const key = `${kind}/${part}`;
  const count = scope.counts.get(key) ?? 0;
  scope.counts.set(key, count + 1);
  return { scope, part, count };
}

/** `msg-3-ada-0`: tick, agent, count. Unique in the world. Outside a running world it depends on the clock. */
export function createWorldId(kind: string): string {
  const current = next(kind);
  if (!current) return `${kind}-${Date.now()}-${++outside}`;
  const { scope: { tick }, part, count } = current;
  return part ? `${kind}-${tick}-${part}-${count}` : `${kind}-${tick}-${count}`;
}

/** For what is saved in a store: like {@link createWorldId}, and different in every run. */
export function createRecordId(kind: string): string {
  const { runId } = storage.getStore()?.scope ?? {};
  return runId ? `${runId}/${createWorldId(kind)}` : randomUUID();
}

/**
 * The date for something that happens in the world. It is the start of the tick, plus a millisecond
 * for each date already given to the same agent. Outside a running world it is the current date.
 */
export function worldNow(): Date {
  const current = next("now");
  return current ? new Date(current.scope.startedAt.getTime() + current.count) : new Date();
}

/**
 * Like `Math.random()`, but in a running world it is drawn from `WorldConfig.seed`: with the same
 * seed the same agent gets the same draws. Plugins and tools need it to be repeatable.
 */
export function worldRandom(): number {
  const current = next("random");
  if (!current) return Math.random();
  const { scope: { seed, tick }, part, count } = current;
  const draw = createHash("sha256").update(JSON.stringify([seed, tick, part, count])).digest();
  return draw.readUIntBE(0, 6) / 2 ** 48;
}
