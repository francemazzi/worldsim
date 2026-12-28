import type { PersistenceStore } from "../types/PersistenceTypes.js";
import type { StoreScope } from "../types/StoreScope.js";
import { scopeKey } from "./scope.js";

/**
 * A persistence store already files its records by world. This one adds the run: `worldId` becomes
 * the key of the scope on the way in, and is itself again on the way out.
 */
export function scopedPersistence<T extends PersistenceStore>(store: T, scope: StoreScope): T {
  // Existing data are filed under the plain id. A world named like the key of a run gets a key too.
  const filed = scope.runId == null && !scope.worldId.startsWith("[") ? scope.worldId : scopeKey(scope);
  const translate = (value: unknown, from: string, to: string): unknown => {
    if (value === from) return to;
    if (Array.isArray(value)) return value.map((item) => (isRecord(item) ? translate(item, from, to) : item));
    return isRecord(value) && value["worldId"] === from ? { ...value, worldId: to } : value;
  };
  const checked = (value: unknown): void => {
    for (const item of [value].flat()) {
      if (isRecord(item) && typeof item["worldId"] === "string" && item["worldId"] !== scope.worldId) {
        throw new Error(`This store holds the data of world "${scope.worldId}", not of "${item["worldId"]}".`);
      }
    }
  };

  return new Proxy(store, {
    get(target, property) {
      if (property === "scope") return scope;
      const member: unknown = Reflect.get(target, property, target);
      if (typeof member !== "function") return member;
      return async (...args: unknown[]) => {
        args.forEach(checked);
        // Methods take the world either in a record or as an argument of its own.
        const position = WORLD_ARGUMENT[property as string];
        if (position != null) checked({ worldId: args[position] });
        const stored = args.map((arg, i) =>
          i === position || typeof arg !== "string" ? translate(arg, scope.worldId, filed) : arg);
        return translate(await (member.apply(target, stored) as Promise<unknown>), filed, scope.worldId);
      };
    },
  });
}

/** Where each method of a PersistenceStore takes the id of the world. */
const WORLD_ARGUMENT: Record<string, number | undefined> = {
  getAgentConfig: 1, listAgentConfigs: 0,
  getMemoryEntries: 1, countMemoryEntries: 1,
  getLatestState: 1, getStateHistory: 1,
  getConversations: 0, getKnowledge: 1,
  getConsent: 0, listConsents: 0, listPolicyAudits: 0,
  estimateAgentStorageUsage: 1, deleteAgentData: 1,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);
}
