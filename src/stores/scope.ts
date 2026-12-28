import type { ScopedStore, StoreScope } from "../types/StoreScope.js";

/** The same text for the same scope, and only for it. */
export function scopeKey({ worldId, runId }: StoreScope): string {
  return JSON.stringify(runId == null ? [worldId] : [worldId, runId]);
}

/** The same store, with the same connection, that sees only the data of `scope`. */
export function viewOf<T extends ScopedStore>(store: T, scope: StoreScope): T {
  if (store.scope) throw new Error(`This store is already limited to ${scopeKey(store.scope)}.`);
  return Object.create(store, { scope: { value: Object.freeze({ ...scope }), enumerable: true } }) as T;
}

export function requireScope({ scope }: ScopedStore, operation: string): string {
  if (!scope) throw new Error(`${operation} needs a scope: call it on store.scoped({ worldId, runId }).`);
  return scopeKey(scope);
}
