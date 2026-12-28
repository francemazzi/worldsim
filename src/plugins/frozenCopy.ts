/**
 * A deep copy that nobody can change. Objects of a class, such as dates, stay the same object: a
 * copy could not keep their behaviour.
 */
export function frozenCopy<T>(value: T): T {
  return copy(value, true, new Map()) as T;
}

/** A deep copy for who may change it, with the same exception for objects of a class. */
export function privateCopy<T>(value: T): T {
  return copy(value, false, new Map()) as T;
}

function copy(value: unknown, freeze: boolean, done: Map<object, unknown>): unknown {
  if (typeof value !== "object" || value === null) return value;
  const known = done.get(value);
  if (known) return known;

  const prototype: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) return value;

  const result: Record<string, unknown> = Array.isArray(value) ? [] as never : {};
  done.set(value, result);
  for (const [key, item] of Object.entries(value)) result[key] = copy(item, freeze, done);
  return freeze ? Object.freeze(result) : result;
}
