import { afterEach, describe, it, expect, vi } from "vitest";
import { PluginRegistry } from "../../src/plugins/PluginRegistry.js";
import type { AgentAction } from "../../src/types/AgentTypes.js";
import type { WorldSimPlugin } from "../../src/types/PluginTypes.js";

function makePlugin(name: string, overrides: Partial<WorldSimPlugin> = {}): WorldSimPlugin {
  return { name, version: "1.0.0", ...overrides };
}

describe("PluginRegistry", () => {
  it("rejects duplicate plugins (same name)", () => {
    const reg = new PluginRegistry();
    reg.register(makePlugin("my-plugin"));
    expect(() => reg.register(makePlugin("my-plugin"))).toThrow(
      'Plugin "my-plugin" is already registered',
    );
  });

  it("getAllTools() aggregates tools from all plugins", () => {
    const reg = new PluginRegistry();
    reg.register(
      makePlugin("p1", {
        tools: [
          { name: "tool-a", description: "A", inputSchema: {}, execute: vi.fn() },
        ],
      }),
    );
    reg.register(
      makePlugin("p2", {
        tools: [
          { name: "tool-b", description: "B", inputSchema: {}, execute: vi.fn() },
          { name: "tool-c", description: "C", inputSchema: {}, execute: vi.fn() },
        ],
      }),
    );

    const tools = reg.getAllTools();
    expect(tools).toHaveLength(3);
    expect(tools.map((t) => t.name)).toEqual(["tool-a", "tool-b", "tool-c"]);
  });

  it("runHook('onAgentStatusChange') does not throw if hook not implemented", async () => {
    const reg = new PluginRegistry();
    reg.register(makePlugin("bare-plugin"));

    await expect(
      reg.runHook(
        "onAgentStatusChange",
        { type: "agent:start", agentId: "a1", requestedBy: "host", tick: 0 },
        "idle",
        "running",
      ),
    ).resolves.toBeUndefined();
  });

  it("runHook() on unimplemented hook does not throw", async () => {
    const reg = new PluginRegistry();
    reg.register(makePlugin("empty"));

    await expect(
      reg.runHook("onWorldTick", 1, {
        worldId: "w1",
        tickCount: 1,
        startedAt: new Date(),
        metadata: {},
      }),
    ).resolves.toBeUndefined();
  });

  it("runHook() isolates errors from sequential plugins", async () => {
    const reg = new PluginRegistry();
    const calls: string[] = [];

    reg.register(
      makePlugin("bad-plugin", {
        onWorldTick: async () => {
          throw new Error("plugin crash");
        },
      }),
    );
    reg.register(
      makePlugin("good-plugin", {
        onWorldTick: async () => {
          calls.push("good");
        },
      }),
    );

    const ctx = { worldId: "w1", tickCount: 1, startedAt: new Date(), metadata: {} };
    await expect(reg.runHook("onWorldTick", 1, ctx)).resolves.toBeUndefined();
    expect(calls).toEqual(["good"]);
  });

  it("runHook() isolates errors from parallel plugins", async () => {
    const reg = new PluginRegistry();
    const calls: string[] = [];

    reg.register(
      makePlugin("bad-parallel", {
        parallel: true,
        onWorldTick: async () => {
          throw new Error("parallel crash");
        },
      }),
    );
    reg.register(
      makePlugin("good-parallel", {
        parallel: true,
        onWorldTick: async () => {
          calls.push("good-p");
        },
      }),
    );

    const ctx = { worldId: "w1", tickCount: 1, startedAt: new Date(), metadata: {} };
    await expect(reg.runHook("onWorldTick", 1, ctx)).resolves.toBeUndefined();
    expect(calls).toEqual(["good-p"]);
  });

  it("runActionHooks() isolates errors from per-action plugins", async () => {
    const reg = new PluginRegistry();
    const calls: string[] = [];

    reg.register(
      makePlugin("crash-action", {
        onAgentAction: async () => {
          throw new Error("action crash");
        },
      }),
    );
    reg.register(
      makePlugin("ok-action", {
        onAgentAction: async (action) => {
          calls.push(action.agentId);
          return action;
        },
      }),
    );

    const action: AgentAction = { agentId: "a1", actionType: "speak", payload: {}, tick: 1 };
    const buildState = () => ({
      agentId: "a1",
      status: "running" as const,
      currentMessages: [],
      loopCount: 0,
      ephemeralMemory: {},
    });

    await expect(
      reg.runActionHooks([action], {} as any, buildState),
    ).resolves.toBeUndefined();
    expect(calls).toEqual(["a1"]);
  });

  it("runMessageRoutedHooks() notifies all observers and isolates failures", async () => {
    const reg = new PluginRegistry();
    const calls: string[] = [];
    reg.register(
      makePlugin("failing-recorder", {
        onMessageRouted: async () => {
          calls.push("failing");
          throw new Error("storage unavailable");
        },
      }),
    );
    reg.register(
      makePlugin("working-recorder", {
        parallel: true,
        onMessageRouted: async (receipt) => {
          calls.push(`${receipt.route}:${receipt.messageId}`);
        },
      }),
    );

    await expect(
      reg.runMessageRoutedHooks(
        {
          messageId: "msg-1",
          from: "alice",
          recipients: ["bob"],
          route: "conversation",
          tick: 1,
        },
        {
          worldId: "w1",
          tickCount: 1,
          startedAt: new Date(),
          metadata: {},
        },
      ),
    ).resolves.toBeUndefined();

    expect(calls).toContain("failing");
    expect(calls).toContain("conversation:msg-1");
  });

  it("registerIfAbsent adds plugin only once", () => {
    const reg = new PluginRegistry();
    expect(reg.registerIfAbsent(makePlugin("needs-satisfier"))).toBe(true);
    expect(reg.hasPlugin("needs-satisfier")).toBe(true);
    expect(reg.registerIfAbsent(makePlugin("needs-satisfier"))).toBe(false);
    expect(reg.getAll()).toHaveLength(1);
  });
});

describe("phases of an action", () => {
  const ctx = { worldId: "w", tickCount: 1, startedAt: new Date(0), metadata: {} };
  const action = (): AgentAction => ({ agentId: "a", actionType: "interact", payload: { items: ["bread"] }, tick: 1 });
  afterEach(() => vi.restoreAllMocks());

  it("shows observers a copy that no other plugin can change", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const seen: unknown[] = [];
    const meddle = async (observed: AgentAction) => {
      (observed.payload as { items: string[] }).items.push("stolen");
    };
    const reg = new PluginRegistry();
    reg.register(makePlugin("meddler", { parallel: true, afterCommit: meddle, onRejected: meddle }));
    const look = async (observed: AgentAction) => void seen.push(observed.payload);
    reg.register(makePlugin("observer", { parallel: true, afterCommit: look, onRejected: look }));
    reg.register(makePlugin("later", { afterCommit: look }));
    const original = action();
    await reg.runCommittedHooks(original, ctx);
    await reg.runRejectedHooks(original, { verdict: "blocked", reason: "no" }, ctx);
    expect(seen).toEqual([{ items: ["bread"] }, { items: ["bread"] }, { items: ["bread"] }]);
    expect(original).toEqual(action());
    expect(reg.getStats()["meddler"]).toMatchObject({ calls: 2, errors: 2 });
  });

  it("gives each parallel batch hook its own actions", async () => {
    const reg = new PluginRegistry();
    const seen: unknown[] = [];
    reg.register(makePlugin("meddler", { parallel: true, onAgentActionsBatch: async (actions) => void actions.splice(0) }));
    reg.register(makePlugin("observer", { parallel: true, onAgentActionsBatch: async (actions) => void seen.push(...actions) }));
    const actions = [action()];
    await reg.runActionHooks(actions, ctx, () => ({}) as never);
    expect(seen).toEqual([action()]);
    expect(actions).toHaveLength(1);
  });

  it("copies cycles and keeps dates", async () => {
    const payload: Record<string, unknown> = { at: new Date(5) };
    payload["self"] = payload;
    const reg = new PluginRegistry();
    let seen: Record<string, unknown> = {};
    reg.register(makePlugin("observer", { afterCommit: async (observed) => { seen = observed.payload as typeof seen; } }));
    await reg.runCommittedHooks({ ...action(), payload }, ctx);
    expect(seen["self"]).toBe(seen);
    expect((seen["at"] as Date).getTime()).toBe(5);
    expect(Object.isFrozen(payload)).toBe(false);
  });

  it("records the name, the duration and the error of a plugin that throws, and goes on", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const failures: unknown[] = [];
    const reg = new PluginRegistry((failure) => failures.push(failure));
    const after = vi.fn(async () => {});
    reg.register(makePlugin("broken", {
      afterCommit: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        throw new Error("disk full");
      },
    }));
    // Not even async: it throws before it returns a promise.
    reg.register(makePlugin("rude", { afterCommit: () => { throw new Error("now"); } }));
    reg.register(makePlugin("healthy", { afterCommit: after }));
    await reg.runCommittedHooks(action(), ctx);

    expect(after).toHaveBeenCalledOnce();
    expect(failures).toMatchObject([
      { plugin: "broken", hook: "afterCommit", error: "disk full" }, { plugin: "rude", hook: "afterCommit", error: "now" },
    ]);
    expect((failures[0] as { durationMs: number }).durationMs).toBeGreaterThanOrEqual(15);
    expect(warn.mock.calls[0]![0]).toMatch(/Plugin "broken" threw in afterCommit after \d+ ms/);
    const stats = reg.getStats();
    expect(stats["broken"]).toMatchObject({ calls: 1, errors: 1 });
    expect(stats["broken"]!.totalMs).toBeGreaterThanOrEqual(15);
    expect(stats["healthy"]).toMatchObject({ calls: 1, errors: 0 });
  });
});
