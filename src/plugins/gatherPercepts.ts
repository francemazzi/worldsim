import type { WorldSimPlugin } from "../types/PluginTypes.js";

/**
 * Adapts a plugin whose `onPerceptDelivered` needs all the percepts of a turn
 * together, for instance to keep only the loudest: the hook runs as
 * `onPerceptsGathered` instead. The rest of the plugin is unchanged.
 */
export function gatherPercepts<T extends WorldSimPlugin>(plugin: T): T {
  return new Proxy(plugin, {
    get(target, key) {
      if (key === "onPerceptDelivered") return undefined;
      const value: unknown = Reflect.get(target, key === "onPerceptsGathered" ? "onPerceptDelivered" : key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
