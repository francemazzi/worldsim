import { DEFAULT_LOCALE } from "../prompts/locale.js";
import type { Locale } from "../types/LocaleTypes.js";
import type { WorldSimPlugin, AgentTool } from "../types/PluginTypes.js";
import type { AgentAction, AgentState } from "../types/AgentTypes.js";
import type { WorldContext } from "../types/WorldTypes.js";
import type { Percept } from "../types/PerceptionTypes.js";
import type { ActionRejection, CheckObjection } from "../types/GovernanceTypes.js";
import { frozenCopy, privateCopy } from "./frozenCopy.js";
import type { NeedsState } from "../types/NeedsTypes.js";
import type { Stimulus } from "../types/StimulusTypes.js";
import type { MessageDeliveryReceipt } from "../messaging/Message.js";

type HookName = keyof {
  [K in keyof WorldSimPlugin as WorldSimPlugin[K] extends
    | ((...args: never[]) => Promise<unknown>)
    | undefined
    ? K
    : never]: true;
};

/** What the hooks of one plugin did so far. */
export interface PluginStats {
  calls: number;
  errors: number;
  /** Time until its hooks returned, waits included. Hooks that run in parallel overlap. */
  totalMs: number;
}

export interface PluginFailure {
  plugin: string;
  hook: string;
  durationMs: number;
  error: string;
}

export class PluginRegistry {
  private plugins: WorldSimPlugin[] = [];
  private readonly stats: Map<string, PluginStats> = new Map();

  constructor(private readonly onFailure?: (failure: PluginFailure) => void) {}

  getStats(): Record<string, PluginStats> {
    return Object.fromEntries([...this.stats].map(([name, stats]) => [name, { ...stats }]));
  }

  /** Runs one hook of one plugin, and records its duration and its error. The error is thrown on. */
  private async measure<T>(plugin: WorldSimPlugin, hook: string, run: () => Promise<T>): Promise<T> {
    const stats = this.stats.get(plugin.name) ?? { calls: 0, errors: 0, totalMs: 0 };
    this.stats.set(plugin.name, stats);
    stats.calls++;
    const start = performance.now();
    try {
      return await run();
    } catch (err) {
      stats.errors++;
      const durationMs = Math.round(performance.now() - start);
      console.warn(`[PluginRegistry] Plugin "${plugin.name}" threw in ${hook} after ${durationMs} ms:`, err);
      this.onFailure?.({ plugin: plugin.name, hook, durationMs, error: err instanceof Error ? err.message : String(err) });
      throw err;
    } finally {
      stats.totalMs += performance.now() - start;
    }
  }

  /** Like {@link measure}, for hooks whose failure must not stop the others. */
  private async attempt<T>(plugin: WorldSimPlugin, hook: string, fallback: T, run: () => Promise<T>): Promise<T> {
    try {
      return await this.measure(plugin, hook, run);
    } catch {
      return fallback;
    }
  }

  register(plugin: WorldSimPlugin): void {
    if (this.plugins.some((p) => p.name === plugin.name)) {
      throw new Error(
        `[PluginRegistry] Plugin "${plugin.name}" is already registered`,
      );
    }
    this.plugins.push(plugin);
  }

  /**
   * Registers a plugin only when no plugin with the same name exists yet.
   * Returns true when the plugin was added.
   */
  registerIfAbsent(plugin: WorldSimPlugin): boolean {
    if (this.plugins.some((p) => p.name === plugin.name)) {
      return false;
    }
    this.plugins.push(plugin);
    return true;
  }

  hasPlugin(name: string): boolean {
    return this.plugins.some((p) => p.name === name);
  }

  /** Returns a snapshot of all registered plugins. */
  getAll(): readonly WorldSimPlugin[] {
    return [...this.plugins];
  }

  async runHook<K extends HookName>(
    hookName: K,
    ...args: Parameters<NonNullable<WorldSimPlugin[K]>>
  ): Promise<void> {
    const call = async (plugin: WorldSimPlugin): Promise<void> => {
      const hook = plugin[hookName] as ((...a: unknown[]) => Promise<unknown>) | undefined;
      if (typeof hook === "function") await this.attempt(plugin, hookName, undefined, () => hook.apply(plugin, args));
    };
    await Promise.all(this.plugins.filter((plugin) => plugin.parallel).map(call));
    for (const plugin of this.plugins.filter((other) => !other.parallel)) await call(plugin);
  }

  async runHookWithTransform<K extends HookName>(
    hookName: K,
    ...args: Parameters<NonNullable<WorldSimPlugin[K]>>
  ): Promise<unknown> {
    let result: unknown = args[0];
    for (const plugin of this.plugins) {
      const hookFn = plugin[hookName];
      if (typeof hookFn === "function") {
        const input = result;
        result = await this.attempt(plugin, hookName, input, () =>
          (hookFn as (...a: unknown[]) => Promise<unknown>).apply(plugin, [input, ...args.slice(1)]));
      }
    }
    return result;
  }

  /** `enforce` mode, before an action is judged. An error is thrown on: the action must not pass. */
  async runProposalHooks(action: AgentAction, state: AgentState): Promise<AgentAction> {
    let current = action;
    for (const plugin of this.plugins) {
      if (!plugin.onActionProposed) continue;
      const input = current;
      current = await this.measure(plugin, "onActionProposed", () => plugin.onActionProposed!(input, state));
    }
    return current;
  }

  /** `enforce` mode: the objections of the plugins to an action. An error is thrown on, as above. */
  async runValidateHooks(action: AgentAction, ctx: WorldContext): Promise<CheckObjection[]> {
    const objections: CheckObjection[] = [];
    const seen = frozenCopy(action);
    for (const plugin of this.plugins) {
      if (!plugin.validate) continue;
      const objection = await this.measure(plugin, "validate", () => plugin.validate!(seen, ctx));
      if (objection) objections.push(objection);
    }
    return objections;
  }

  /** The action has taken effect. */
  async runCommittedHooks(action: AgentAction, ctx: WorldContext): Promise<void> {
    if (this.plugins.some((plugin) => plugin.afterCommit)) await this.runHook("afterCommit", frozenCopy(action), ctx);
  }

  /** The action was rejected and has no effect. */
  async runRejectedHooks(action: AgentAction, rejection: ActionRejection, ctx: WorldContext): Promise<void> {
    if (this.plugins.some((plugin) => plugin.onRejected)) {
      await this.runHook("onRejected", frozenCopy(action), Object.freeze(rejection), ctx);
    }
  }

  /** `enforce` mode, for an allowed action: the plugins that did not see the proposal. */
  async runApprovedActionHooks(action: AgentAction, state: AgentState): Promise<AgentAction> {
    let current = action;
    for (const plugin of this.plugins) {
      if (plugin.onActionProposed || !plugin.onAgentAction) continue;
      const input = current;
      current = await this.attempt(plugin, "onAgentAction", input, () => plugin.onAgentAction!(input, state));
    }
    return current;
  }

  /**
   * Runs stimulus transform hooks in registration order. These hooks are
   * intentionally sequential because each plugin receives the previous
   * plugin's transformed stimulus; returning null cancels emission.
   */
  async runStimulusEmitHooks(
    stimulus: Stimulus,
    ctx: WorldContext,
  ): Promise<Stimulus | null> {
    let current: Stimulus | null = stimulus;
    for (const plugin of this.plugins) {
      if (!current) return null;
      if (typeof plugin.onStimulusEmit !== "function") continue;
      const input: Stimulus = current;
      current = await this.attempt<Stimulus | null>(plugin, "onStimulusEmit", input, () => plugin.onStimulusEmit!(input, ctx));
    }
    return current;
  }

  /**
   * Runs percept transform hooks in registration order. Returning an empty
   * array is the supported way for a plugin to filter all percepts.
   */
  async runPerceptDeliveredHooks(
    agentId: string,
    percepts: Percept[],
    ctx: WorldContext,
  ): Promise<Percept[]> {
    return this.runPerceptHooks("onPerceptDelivered", agentId, percepts, ctx);
  }

  hasHook(hook: keyof WorldSimPlugin): boolean {
    return this.plugins.some((plugin) => typeof plugin[hook] === "function");
  }

  /** Same contract as {@link runPerceptDeliveredHooks}, on all the percepts of a turn. */
  async runPerceptsGatheredHooks(
    agentId: string,
    percepts: Percept[],
    ctx: WorldContext,
  ): Promise<Percept[]> {
    return this.runPerceptHooks("onPerceptsGathered", agentId, percepts, ctx);
  }

  private async runPerceptHooks(
    hook: "onPerceptDelivered" | "onPerceptsGathered",
    agentId: string,
    percepts: Percept[],
    ctx: WorldContext,
  ): Promise<Percept[]> {
    let current = percepts;
    for (const plugin of this.plugins) {
      if (typeof plugin[hook] !== "function") continue;
      const input = current;
      current = await this.attempt(plugin, hook, input, () => plugin[hook]!(agentId, input, ctx));
    }
    return current;
  }

  /**
   * Notifies delivery observers after routing has completed. Observer failures
   * are isolated by runHook and never roll back or duplicate a message.
   */
  async runMessageRoutedHooks(
    receipt: MessageDeliveryReceipt,
    ctx: WorldContext,
  ): Promise<void> {
    await this.runHook("onMessageRouted", receipt, ctx);
  }

  /**
   * Runs needs transform hooks in registration order after the tracker has
   * applied its own tick update. Plugins may return a replacement state.
   */
  async runNeedsTickHooks(
    agentId: string,
    needs: NeedsState,
    ctx: WorldContext,
  ): Promise<NeedsState> {
    let current = needs;
    for (const plugin of this.plugins) {
      if (typeof plugin.onNeedsTick !== "function") continue;
      const input = current;
      current = await this.attempt(plugin, "onNeedsTick", input, () => plugin.onNeedsTick!(agentId, input, ctx));
    }
    return current;
  }

  /**
   * Runs action hooks efficiently:
   * - Plugins with onAgentActionsBatch get called once with all actions
   * - Plugins with only onAgentAction get called per-action (sequential)
   */
  async runActionHooks(
    actions: AgentAction[],
    ctx: WorldContext,
    buildState: (action: AgentAction) => AgentState,
    opts?: { skipPerAction?: boolean },
  ): Promise<void> {
    if (actions.length === 0) return;

    const batchPlugins: WorldSimPlugin[] = [];
    const perActionPlugins: WorldSimPlugin[] = [];

    for (const plugin of this.plugins) {
      if (typeof plugin.onAgentActionsBatch === "function") {
        batchPlugins.push(plugin);
      } else if (typeof plugin.onAgentAction === "function") {
        perActionPlugins.push(plugin);
      }
    }

    await Promise.all(batchPlugins.filter((plugin) => plugin.parallel).map((plugin) => {
      // They run at the same time: a change made by one must not reach the others.
      const own = privateCopy(actions);
      return this.attempt(plugin, "onAgentActionsBatch", undefined, () => plugin.onAgentActionsBatch!(own, ctx));
    }));
    for (const plugin of batchPlugins.filter((other) => !other.parallel)) {
      await this.attempt(plugin, "onAgentActionsBatch", undefined, () => plugin.onAgentActionsBatch!(actions, ctx));
    }

    // Run per-action hooks for plugins without batch support
    if (!opts?.skipPerAction && perActionPlugins.length > 0) {
      for (const action of actions) {
        const state = buildState(action);
        for (const plugin of perActionPlugins) {
          await this.attempt(plugin, "onAgentAction", action, () => plugin.onAgentAction!(action, state));
        }
      }
    }
  }

  getAllTools(locale: Locale = DEFAULT_LOCALE): AgentTool[] {
    return this.plugins.flatMap((p) => p.toolsIn?.(locale) ?? p.tools ?? []);
  }

  getToolsByNames(names: string[], locale?: Locale): AgentTool[] {
    const all = this.getAllTools(locale);
    return all.filter((t) => names.includes(t.name));
  }

  getPlugin(name: string): WorldSimPlugin | undefined {
    return this.plugins.find((p) => p.name === name);
  }

  getPlugins(): readonly WorldSimPlugin[] {
    return this.plugins;
  }

  /**
   * Returns the first plugin that satisfies the given capability predicate,
   * or undefined if none does. This lets the engine talk to plugins through
   * structural capability interfaces instead of concrete classes or plugin
   * name strings.
   */
  getCapability<T>(
    predicate: (p: WorldSimPlugin) => p is WorldSimPlugin & T,
  ): (WorldSimPlugin & T) | undefined {
    return this.plugins.find(predicate);
  }

  /**
   * Returns every plugin that satisfies the given capability predicate.
   */
  getCapabilities<T>(
    predicate: (p: WorldSimPlugin) => p is WorldSimPlugin & T,
  ): (WorldSimPlugin & T)[] {
    return this.plugins.filter(predicate);
  }
}
