import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import { InMemoryFederationTransport } from "../../src/federation/InMemoryFederationTransport.js";
import { reportGeneratorPlugin } from "../../src/plugins/built-in/ReportGeneratorPlugin.js";
import { McpClientManager } from "../../src/mcp/McpClientManager.js";
import type { WorldConfig } from "../../src/types/WorldTypes.js";

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function world(overrides: Partial<WorldConfig> = {}, onTick?: (tick: number, engine: WorldEngine) => unknown) {
  const transport = new InMemoryFederationTransport();
  const engine = new WorldEngine({
    worldId: "w",
    maxTicks: 4,
    llm: { baseURL: "http://unused", apiKey: "unused", model: "unused" },
    federation: { transport, worldNode: { worldId: "w", displayName: "W", capabilities: [] } },
    ...overrides,
  });
  const seen = { stops: 0, running: 0, mostAtOnce: 0, ticks: [] as number[] };
  engine.use({
    name: "probe",
    version: "1.0.0",
    async onWorldTick(tick) {
      seen.mostAtOnce = Math.max(seen.mostAtOnce, ++seen.running);
      seen.ticks.push(tick);
      await delay(5);
      await onTick?.(tick, engine);
      seen.running--;
    },
    async onWorldStop() {
      seen.stops++;
    },
  });
  return { engine, seen, leave: vi.spyOn(transport, "unregisterNode") };
}

let disconnect: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  disconnect = vi.spyOn(McpClientManager.prototype, "disconnectAll");
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("one loop for each world", () => {
  it("never overlaps ticks when it is paused and resumed during one", async () => {
    let resumed: Promise<void> | undefined;
    const { engine, seen } = world({}, (tick) => {
      if (tick !== 2) return;
      setTimeout(() => {
        void engine.pause();
        resumed = engine.resume();
      }, 0);
      return delay(15);
    });
    await engine.start();
    await resumed;
    expect(seen).toMatchObject({ mostAtOnce: 1, ticks: [1, 2, 3, 4], stops: 1 });
  });

  it("does not start twice", async () => {
    const { engine, seen } = world();
    await Promise.all([engine.start(), engine.start()]);
    expect(seen).toMatchObject({ mostAtOnce: 1, ticks: [1, 2, 3, 4], stops: 1 });
    await expect(engine.start()).rejects.toThrow("cannot start again");
  });

  it("resolves pause() when no tick is running, and continues from there", async () => {
    const { engine, seen } = world();
    const started = engine.start();
    await vi.waitFor(() => expect(seen.running).toBe(1), { interval: 1 });
    await engine.pause();
    expect(seen.running).toBe(0);
    expect(engine.getStatus()).toBe("paused");
    await started;
    expect(seen.stops).toBe(0);
    await engine.resume();
    expect(seen).toMatchObject({ ticks: [1, 2, 3, 4], stops: 1 });
  });

  it("keeps a pause asked for while the world is starting", async () => {
    const { engine, seen } = world();
    engine.beforeStart(() => delay(10));
    const started = engine.start();
    await engine.pause();
    await started;
    expect(engine.getStatus()).toBe("paused");
    expect(seen.ticks).toEqual([]);
    await engine.resume();
    expect(seen.ticks).toEqual([1, 2, 3, 4]);
  });

  it("does not wait for the next tick before pausing or stopping", async () => {
    const { engine, seen } = world({ tickIntervalMs: 60_000 });
    void engine.start();
    await vi.waitFor(() => expect(seen.ticks).toEqual([1]));
    await engine.pause();
    await engine.stop();
    expect(seen).toMatchObject({ ticks: [1], stops: 1 });
  });

  it("lets a plugin pause and stop the world from inside a tick", async () => {
    const { engine, seen } = world({}, async (tick, self) => {
      if (tick === 1) await self.pause();
      if (tick === 2) await self.stop();
    });
    await engine.start();
    expect(engine.getStatus()).toBe("paused");
    await engine.resume();
    expect(engine.getStatus()).toBe("stopped");
    expect(seen).toMatchObject({ ticks: [1, 2], stops: 1 });
  });
});

describe("the end of a world", () => {
  const expectClosedOnce = ({ seen, leave }: ReturnType<typeof world>): void => {
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(leave).toHaveBeenCalledTimes(1);
    expect(seen.stops).toBe(1);
  };

  it("closes everything once at a natural end, and stop() adds nothing", async () => {
    const run = world();
    const report = reportGeneratorPlugin({ engine: run.engine });
    run.engine.use(report.plugin);
    await run.engine.start();
    expectClosedOnce(run);
    const result = report.getReport();
    expect(result).not.toBeNull();
    await run.engine.stop();
    await run.engine.stop();
    expectClosedOnce(run);
    expect(report.getReport()).toBe(result);
  });

  it("closes everything once after the tick in progress when it is stopped", async () => {
    const run = world();
    const started = run.engine.start();
    await vi.waitFor(() => expect(run.seen.running).toBe(1), { interval: 1 });
    await Promise.all([run.engine.stop(), run.engine.stop()]);
    expect(run.seen.running).toBe(0);
    expectClosedOnce(run);
    await started;
    expect(run.seen.ticks).toEqual([1]);
  });

  it("closes everything once after an error, which start() reports", async () => {
    const run = world({}, (tick, engine) => {
      if (tick === 2) engine.intervene({ id: "bad", rulesPatch: { remove: ["missing"] } });
    });
    await expect(run.engine.start()).rejects.toThrow("missing");
    expectClosedOnce(run);
    expect(run.engine.getStatus()).toBe("stopped");
    expect(run.engine.getEventLog().filter((e) => e.type === "world:failed")).toHaveLength(1);
    await run.engine.stop();
    expectClosedOnce(run);
  });

  it("closes what was opened when it fails to start", async () => {
    const run = world();
    run.engine.beforeStart(async () => { throw new Error("no database"); });
    await expect(run.engine.start()).rejects.toThrow("no database");
    expect(disconnect).toHaveBeenCalledTimes(1);
    // Plugins never saw the world begin.
    expect(run.seen.stops).toBe(0);
  });

  it("goes on closing when one step fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    disconnect.mockRejectedValueOnce(new Error("stuck server"));
    const run = world();
    await run.engine.start();
    expectClosedOnce(run);
    expect(warn.mock.calls.join()).toContain("Could not disconnect MCP");
  });
});
