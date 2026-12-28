import type { AgentInternalState } from "../../types/AgentTypes.js";

/**
 * Copies arrays, plain objects, `Date`, `Map` and `Set` at any depth.
 *
 * Class instances and functions stay shared: copying them would lose their
 * behaviour. Unlike `structuredClone`, they do not make the copy fail.
 */
export function cloneValue<T>(value: T): T {
  return copy(value, new Map()) as T;
}

/** A copy whose arrays and plain objects cannot be changed, so many readers can share it. */
export function frozenCopy<T>(value: T): T {
  return freeze(cloneValue(value));
}

function freeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return value;
  Object.freeze(value);
  for (const item of Object.values(value)) freeze(item);
  return value;
}

export function createInitialState(
  initial: Partial<AgentInternalState> | undefined,
): AgentInternalState {
  return cloneValue({
    mood: "neutral",
    energy: 100,
    goals: [],
    beliefs: {},
    knowledge: {},
    custom: {},
    ...initial,
  });
}

function copy(value: unknown, seen: Map<object, unknown>): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return seen.get(value);

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) out.push(copy(item, seen));
    return out;
  }
  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof Map) {
    const out = new Map<unknown, unknown>();
    seen.set(value, out);
    for (const [key, item] of value) out.set(copy(key, seen), copy(item, seen));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set<unknown>();
    seen.set(value, out);
    for (const item of value) out.add(copy(item, seen));
    return out;
  }

  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;
  const out = Object.create(prototype) as object;
  seen.set(value, out);
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(out, key, {
      value: copy(item, seen),
      configurable: true,
      enumerable: true,
      writable: true,
    });
  }
  return out;
}
