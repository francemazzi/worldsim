import { AsyncLocalStorage } from "node:async_hooks";
import { inWorld } from "../worldScope.js";
import type { WorldEngineRuntime } from "./WorldEngineRuntime.js";

interface WorldLifecycleSteps {
  bootstrap: () => Promise<void>;
  executeTick: () => Promise<void>;
  /** Waits for what the last tick left running. */
  settle: () => Promise<void>;
  logEvent: (type: string, agentId: string, payload: unknown) => void;
}

/** A signal that resolves once. */
function createSignal(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/**
 * Owns the only loop of a world. A natural end, an error and `stop()` all end
 * in {@link finalise}, which runs once.
 */
export class WorldLifecycle {
  /** The bootstrap or loop at work. Undefined when the world is idle, paused or over. */
  private run: Promise<void> | undefined;
  private ending: Promise<void> | undefined;
  private bootstrapped = false;
  /** Resolved when the status changes, to cut short the wait between ticks. */
  private statusChange = createSignal();
  /**
   * Marks the code called by the loop. It cannot wait for the loop to go idle,
   * because the loop is waiting for it.
   */
  private readonly caller = new AsyncLocalStorage<{ active: boolean }>();

  constructor(
    private readonly runtime: WorldEngineRuntime,
    private readonly steps: WorldLifecycleSteps,
  ) {}

  /** Resolves when the loop goes idle: at the end, or at a pause. */
  async start(): Promise<void> {
    if (this.run) return this.isInsideRun() ? undefined : this.run;
    if (this.runtime.status !== "idle") {
      throw new Error(
        `This world is ${this.runtime.status} and cannot start again. ` +
          (this.runtime.status === "paused" ? "Use resume()." : "Create a new WorldEngine."),
      );
    }
    this.runtime.status = "bootstrapping";
    return this.track(async () => {
      await this.insideRun(this.steps.bootstrap);
      this.bootstrapped = true;
      // A pause or a stop may have been asked for in the meantime.
      if (this.runtime.status === "bootstrapping") this.runtime.status = "running";
      await this.loop();
    });
  }

  /** Resolves when no tick is running, or when the world is resumed first. */
  async pause(): Promise<void> {
    if (this.runtime.status !== "running" && this.runtime.status !== "bootstrapping") return;
    this.setStatus("paused");
    if (this.isInsideRun()) return;
    await Promise.race([this.settled(), this.statusChange.promise]);
  }

  async resume(): Promise<void> {
    if (this.runtime.status !== "paused") return;
    this.setStatus(this.run && !this.bootstrapped ? "bootstrapping" : "running");
    // The loop has not left its tick yet: it goes on, and no second one starts.
    if (this.run) return this.isInsideRun() ? undefined : this.run;
    return this.track(() => this.loop());
  }

  /** Lets the current tick finish, then closes the world. Does nothing if it is already over. */
  async stop(): Promise<void> {
    if (this.runtime.status !== "stopped") this.setStatus("stopped");
    if (this.isInsideRun()) return;
    await this.settled();
    await this.finalise(true, "stopped");
  }

  private async loop(): Promise<void> {
    const { replay, config: { maxTicks = Infinity, tickIntervalMs = 0 } } = this.runtime;
    const lastTick = replay && !replay.goesLive ? Math.min(replay.until, maxTicks) : maxTicks;
    while (this.runtime.status === "running" && this.runtime.clock.current() < lastTick) {
      await this.insideRun(this.steps.executeTick);
      if (tickIntervalMs > 0 && this.runtime.status === "running" && !replay?.active) await this.waitForNextTick(tickIntervalMs);
    }
    if (this.runtime.status === "paused") return;
    const stopped = this.runtime.status === "stopped";
    this.runtime.status = "stopped";
    await this.finalise(stopped, stopped ? "stopped" : "completed");
  }

  private track(work: () => Promise<void>): Promise<void> {
    const run = work()
      .catch(async (error: unknown) => {
        this.runtime.status = "stopped";
        this.steps.logEvent("world:failed", "", { error: error instanceof Error ? error.message : String(error) });
        await this.finalise(false, "failed");
        throw error;
      })
      .finally(() => { this.run = undefined; });
    this.run = run;
    return run;
  }

  /** Closes every resource once, whatever ended the world. One failure does not skip the rest. */
  private finalise(stopAgents: boolean, outcome: "completed" | "stopped" | "failed"): Promise<void> {
    this.ending ??= this.insideRun(async () => {
      const { runtime } = this;
      if (stopAgents) {
        await this.attempt("stop agents", () => {
          for (const agent of runtime.agentRegistry.list()) {
            if (agent.status !== "stopped") agent.stop(runtime.clock.current());
          }
        });
      }
      await this.attempt("settle the last tick", this.steps.settle);
      await this.attempt("disconnect MCP", () => runtime.mcpClientManager.disconnectAll());
      await this.attempt("leave the federation", () => runtime.federationBus?.stop());
      if (runtime.pluginsStarted) {
        await runtime.pluginRegistry.runHook("onWorldStop", runtime.context, runtime.eventLog.toArray());
      }
      runtime.journal?.record("run:end", { facts: { outcome } });
      await this.attempt("close the journal", () => runtime.journal?.close());
      if (stopAgents) {
        runtime.agentRegistry.clear();
        runtime.messageBus.clear();
        runtime.controlChannel.clear();
        runtime.controlAgents = [];
        runtime.personAgents = [];
      }
    });
    return this.ending;
  }

  private async attempt(step: string, work: () => void | Promise<void> | undefined): Promise<void> {
    try {
      await work();
    } catch (error) {
      console.warn(`[WorldEngine] Could not ${step}:`, error);
    }
  }

  private async insideRun(work: () => Promise<void>): Promise<void> {
    const caller = { active: true };
    try {
      await this.caller.run(caller, () => inWorld(this.runtime.scope, work));
    } finally {
      // A timer or a server created by the work is not part of the loop.
      caller.active = false;
    }
  }

  private isInsideRun(): boolean {
    return this.caller.getStore()?.active === true;
  }

  /** The end of the current run. Its error belongs to who started it. */
  private async settled(): Promise<void> {
    await this.run?.catch(() => undefined);
  }

  private setStatus(status: WorldEngineRuntime["status"]): void {
    this.runtime.status = status;
    this.statusChange.resolve();
    this.statusChange = createSignal();
  }

  private async waitForNextTick(ms: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const elapsed = new Promise<void>((resolve) => { timer = setTimeout(resolve, ms); });
    await Promise.race([elapsed, this.statusChange.promise]);
    clearTimeout(timer);
  }
}
