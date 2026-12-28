import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import type { LLMResponse } from "../../src/llm/LLMAdapter.js";
import { McpClientManager } from "../../src/mcp/McpClientManager.js";
import { FileToolLedger, InMemoryToolLedger } from "../../src/tools/ToolLedger.js";
import { ToolRunner } from "../../src/tools/ToolRunner.js";
import { declareToolEffect } from "../../src/tools/toolEffects.js";
import type { AgentConfig, AgentMessage } from "../../src/types/AgentTypes.js";
import type { AgentTool } from "../../src/types/PluginTypes.js";
import type { ToolLedger } from "../../src/types/ToolTypes.js";
import type { WorldConfig, WorldContext } from "../../src/types/WorldTypes.js";

let warn: ReturnType<typeof vi.spyOn>;
let folder: string;
beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  folder = await mkdtemp(join(tmpdir(), "worldsim-ledger-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(folder, { recursive: true, force: true });
});

const ctx = (agentId = "a", tick = 1, worldId = "w"): WorldContext =>
  ({ worldId, tickCount: tick, startedAt: new Date(0), metadata: { currentAgentId: agentId } });

function makeTool(overrides: Partial<AgentTool> = {}) {
  const execute = vi.fn(async (_input: unknown, _ctx: WorldContext): Promise<unknown> => ({ sent: true }));
  const tool: AgentTool = { name: "send_mail", description: "d", inputSchema: { type: "object" }, effect: "external", execute, ...overrides };
  return { tool, execute };
}

/** A world where `a` calls each tool once with `{ to: "bruno" }`, then observes. */
async function run(tools: AgentTool[], config: Partial<WorldConfig> = {}, agent: Partial<AgentConfig> = {}, blocks = false) {
  const asked: string[] = [];
  const prompts: string[] = [];
  let turn = 0;
  const engine = new WorldEngine({
    worldId: "w", maxTicks: 1, llm: { baseURL: "http://unused.test", apiKey: "test", model: "world" },
    adapterFactory: ({ model }) => {
      const chat = async (messages: AgentMessage[], available: AgentTool[] = []): Promise<LLMResponse> => {
        if (model === "governor") {
          const actions = messages.at(-1)!.content.split("\n").flatMap((line) => (line.startsWith("{") ? [JSON.parse(line)] : []));
          asked.push(...actions.map((action) => action.payload.toolName ?? action.actionType));
          return { content: JSON.stringify(actions.map(({ actionId }) => ({ actionId, verdict: blocks ? "blocked" : "approved", reason: "r" }))) };
        }
        prompts.push(messages.map((message) => message.content).join("\n"));
        if (model === "a" && turn++ === 0 && available.length > 0) {
          return { content: "", toolCalls: available.map(({ name }, i) => ({ id: `${i}`, name, arguments: { to: "bruno" } })) };
        }
        return { content: '{"actionType":"observe","content":"ok"}' };
      };
      return { chat: (messages) => chat(messages), chatWithTools: chat };
    },
    ...config,
  });
  engine.intervene({ id: "r", rulesPatch: { add: [{ id: "r", priority: 1, scope: "all", instruction: "Be kind", enforcement: "hard" }] } });
  engine.addAgent({ id: "a", role: "person", name: "a", iterationsPerTick: 1, llm: { model: "a" }, tools, ...agent });
  if (config.governance) engine.addAgent({ id: "governor", role: "control", name: "g", llm: { model: "governor" } });
  await engine.start();
  return { engine, asked, prompt: prompts.at(-1)!, events: engine.getEventLog().map((event) => event.type) };
}

describe("approval by effect", () => {
  it("lets a read run during reasoning, and makes writes wait for the decision", async () => {
    const read = makeTool({ name: "look", effect: "read" });
    const write = makeTool({ name: "plant", effect: "simulated-write" });
    const external = makeTool();
    const fetchOnly = makeTool({ name: "forecast", readOnly: true });
    const all = [read, write, external, fetchOnly];
    const { asked } = await run(all.map(({ tool }) => tool), { governance: { mode: "enforce" } }, {}, true);
    expect(asked).toEqual(["plant", "send_mail"]);
    expect(all.map(({ execute }) => execute.mock.calls.length)).toEqual([1, 0, 0, 1]);
  });
});

describe.each<[string, () => () => ToolLedger]>([
  ["in memory", () => { const ledger = new InMemoryToolLedger(); return () => ledger; }],
  // Each time as a new process would open it.
  ["in a file", () => () => new FileToolLedger(join(folder, "deep", "ledger.jsonl"))],
])("external calls with a ledger %s", (_name, setUp) => {
  let open: () => ToolLedger;
  beforeEach(() => { open = setUp(); });
  const runner = (config = {}) => new ToolRunner({ ledger: open(), ...config });

  it("are made once for the same agent, tick and input", async () => {
    const { tool, execute } = makeTool();
    expect(await runner().run(tool, { to: "bruno", text: "hi" }, ctx())).toEqual({ sent: true });
    expect(await runner().run(tool, { text: "hi", to: "bruno" }, ctx())).toEqual({ sent: true });
    expect(execute).toHaveBeenCalledOnce();
    const key = execute.mock.calls[0]![1].metadata["idempotencyKey"];
    expect(key).toMatch(/^[0-9a-f]{64}$/);

    await runner().run(tool, { to: "bruno", text: "bye" }, ctx());
    await runner().run(tool, { to: "bruno", text: "hi" }, ctx("b"));
    await runner().run(tool, { to: "bruno", text: "hi" }, ctx("a", 2));
    await runner().run(tool, { to: "bruno", text: "hi" }, ctx("a", 1, "another"));
    expect(new Set(execute.mock.calls.map(([, c]) => c.metadata["idempotencyKey"])).size).toBe(5);
  });

  it("are uncertain after a timeout, and not retried", async () => {
    const { tool, execute } = makeTool({ timeoutMs: 20 });
    execute.mockImplementation(() => new Promise(() => {}));
    await expect(runner().run(tool, {}, ctx())).rejects.toThrow("no answer after 20 ms. It may have taken effect");
    const key = String(execute.mock.calls[0]![1].metadata["idempotencyKey"]);
    expect(await open().get(key)).toMatchObject({ status: "uncertain", tool: "send_mail", agentId: "a", tick: 1 });
    await expect(runner().run(tool, {}, ctx())).rejects.toThrow("It was not called again");
    expect(execute).toHaveBeenCalledOnce();
  });

  it("are not retried after a crash during the call", async () => {
    const ledger = open();
    const { tool, execute } = makeTool();
    let during: string | undefined;
    execute.mockImplementation(async (_input, { metadata }) => {
      during = (await ledger.get(String(metadata["idempotencyKey"])))?.status;
      return new Promise(() => {});
    });
    void new ToolRunner({ ledger }).run(tool, {}, ctx());
    await vi.waitFor(() => expect(during).toBe("started"));
    await expect(runner().run(tool, {}, ctx())).rejects.toThrow("It was not called again");
    expect(execute).toHaveBeenCalledOnce();
  });

  it("can be retried when they only read", async () => {
    const { tool, execute } = makeTool({ readOnly: true });
    execute.mockRejectedValueOnce(new Error("offline"));
    await expect(runner().run(tool, {}, ctx())).rejects.toThrow(/^offline$/);
    expect(await runner().run(tool, {}, ctx())).toEqual({ sent: true });
  });

  it("are never made in replay", async () => {
    const { tool, execute } = makeTool();
    await runner().run(tool, { to: "bruno" }, ctx());
    const replay = runner({ external: "replay" });
    expect(await replay.run(tool, { to: "bruno" }, ctx())).toEqual({ sent: true });
    await expect(replay.run(tool, { to: "carla" }, ctx())).rejects.toThrow("no recorded result");
    expect(execute).toHaveBeenCalledOnce();
    const { tool: plant, execute: grow } = makeTool({ effect: "simulated-write" });
    await replay.run(plant, {}, ctx());
    await replay.run(plant, {}, ctx());
    expect(grow).toHaveBeenCalledTimes(2);
  });
});

describe("a ledger that fails", () => {
  const failOn = (status: string): ToolLedger => ({
    get: async () => undefined,
    save: async (record) => { if (record.status === status) throw new Error("disk full"); },
  });

  it("stops the call when it cannot announce it", async () => {
    const { tool, execute } = makeTool();
    await expect(new ToolRunner({ ledger: failOn("started") }).run(tool, {}, ctx())).rejects.toThrow("disk full");
    expect(execute).not.toHaveBeenCalled();
  });

  it("does not hide the result of a call that was made", async () => {
    const { tool } = makeTool();
    expect(await new ToolRunner({ ledger: failOn("done") }).run(tool, {}, ctx())).toEqual({ sent: true });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("was not saved"), expect.any(Error));
  });

  it("survives a line cut by a crash", async () => {
    const path = join(folder, "ledger.jsonl");
    const record = { key: "k1", tool: "t", agentId: "a", tick: 1, status: "done" as const, result: 1 };
    await new FileToolLedger(path).save(record);
    await appendFile(path, '{"key":"k2","to');
    await new FileToolLedger(path).save({ ...record, key: "k3" });
    const reopened = new FileToolLedger(path);
    expect(await reopened.get("k1")).toEqual(record);
    expect(await reopened.get("k2")).toBeUndefined();
    expect(await reopened.get("k3")).toEqual({ ...record, key: "k3" });
    expect((await readFile(path, "utf8")).split("\n")).toHaveLength(4);
  });
});

function mockMcp(connection: object) {
  const manager = McpClientManager.prototype as unknown as { createClient(): Promise<object> };
  return vi.spyOn(manager, "createClient").mockResolvedValue(connection);
}

describe("a repeated simulation", () => {
  it("sends nothing twice", async () => {
    const { tool, execute } = makeTool();
    const ledger = () => new FileToolLedger(join(folder, "ledger.jsonl"));
    await run([tool], { tools: { ledger: ledger() } });
    const again = await run([tool], { tools: { ledger: ledger() } });
    expect(execute).toHaveBeenCalledOnce();
    expect(again.events).toContain("tool:repeated");
    expect(again.prompt).toContain('{"sent":true}');
  });

  it("replays the tools of an MCP server without connecting to it", async () => {
    const callTool = vi.fn(async () => ({ content: [{ type: "text", text: "posted" }] }));
    const connect = mockMcp({
      client: { listTools: async () => ({ tools: [{ name: "post", inputSchema: { type: "object" } }] }), callTool, close: async () => {} },
      transport: { close: async () => {} },
    });
    const mcp = { mcp: [{ name: "board", transport: "stdio" as const, command: "unused" }] };
    const ledger = new InMemoryToolLedger();
    const live = await run([], { tools: { ledger } }, mcp);
    expect(live.prompt).toContain("posted");
    const replay = await run([], { tools: { ledger, external: "replay" } }, mcp);
    expect(replay.prompt).toContain("posted");
    expect(connect).toHaveBeenCalledOnce();
    expect(callTool).toHaveBeenCalledOnce();
  });

  it("treats a failed MCP call as uncertain", async () => {
    mockMcp({
      client: {
        listTools: async () => ({ tools: [{ name: "post", inputSchema: { type: "object" } }] }),
        callTool: async () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); },
        close: async () => {},
      },
      transport: { close: async () => {} },
    });
    const { events, prompt } = await run([], {}, { mcp: [{ name: "board", transport: "stdio", command: "unused" }] });
    expect(events).toContain("tool:uncertain");
    expect(prompt).toContain("It may have taken effect");
  });
});

describe("a tool without an effect", () => {
  const undeclared = () => makeTool({ name: "mystery", effect: undefined });

  it("runs with a warning by default", async () => {
    const { tool, execute } = undeclared();
    await run([tool]);
    expect(execute).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("do not declare an effect: mystery"));
  });

  it("is refused when the world asks for it, and in replay", async () => {
    const { tool, execute } = undeclared();
    await expect(run([tool], { tools: { undeclared: "reject" } })).rejects.toThrow("mystery");
    await expect(run([tool], { tools: { external: "replay", ledger: new InMemoryToolLedger() } })).rejects.toThrow("mystery");
    expect(execute).not.toHaveBeenCalled();
    await run([declareToolEffect(tool, "simulated-write")], { tools: { undeclared: "reject" } });
    expect(execute).toHaveBeenCalledOnce();
  });
});

it("needs the ledger and the world of the recorded run to replay", () => {
  const config = { llm: { baseURL: "http://unused.test", apiKey: "k", model: "m" } };
  expect(() => new WorldEngine({ ...config, worldId: "w", tools: { external: "replay" } })).toThrow("tools.ledger");
  expect(() => new WorldEngine({ ...config, tools: { external: "replay", ledger: new InMemoryToolLedger() } })).toThrow("worldId");
  expect(() => new WorldEngine({ ...config, tools: { external: "dry" as never } })).toThrow('use "live" or "replay"');
});
