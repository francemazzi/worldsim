import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import packageJson from "../../package.json" with { type: "json" };
import { JournalReader, WorldEngine } from "../../src/index.js";
import type { JournalEntry, LLMAdapter, WorldConfig } from "../../src/index.js";
import { describeConfig } from "../../src/journal/describeConfig.js";
import { StudioServer } from "../../src/studio/StudioServer.js";
import { InMemoryGraphStore } from "../../src/stores/InMemoryGraphStore.js";
import { VERSION } from "../../src/version.js";

let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "journal-")); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

const KEY = "sk-synthetic-0123456789";
const speaking = (content = "good morning"): LLMAdapter => {
  const chat = async () => {
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 3));
    return { content: JSON.stringify({ actionType: "speak", content }), usage: { inputTokens: 10, outputTokens: 5 } };
  };
  return { chat, chatWithTools: chat };
};

function createWorld(config: Partial<WorldConfig> = {}, agents = 2): WorldEngine {
  const engine = new WorldEngine({
    worldId: "village",
    maxTicks: 2,
    llm: { baseURL: "http://unused.test/v1", apiKey: KEY, model: "mock-model" },
    adapterFactory: () => speaking(),
    journal: { directory },
    ...config,
  });
  for (let i = 0; i < agents; i++) engine.addAgent({ id: `agent-${i}`, role: "person", name: `Agent ${i}`, iterationsPerTick: 1 });
  return engine;
}

async function read(runId: string): Promise<{ reader: JournalReader; entries: JournalEntry[] }> {
  const reader = await JournalReader.open(join(directory, runId));
  const entries: JournalEntry[] = [];
  for await (const entry of reader.entries()) entries.push(entry);
  return { reader, entries };
}

const ofType = (entries: JournalEntry[], type: string): JournalEntry[] => entries.filter((entry) => entry.type === type);
const filesOf = (runId: string): string =>
  readdirSync(join(directory, runId)).map((file) => readFileSync(join(directory, runId, file), "utf8")).join("\n");

describe("run identity", () => {
  it("is given by the engine, or by the caller", async () => {
    const [a, b] = [createWorld({ journal: undefined }), createWorld({ journal: undefined })];
    expect(a.getRunId()).toMatch(/^[\w-]{36}$/);
    expect(a.getRunId()).not.toBe(b.getRunId());
    expect(a.getContext().runId).toBe(a.getRunId());
    expect(createWorld({ runId: "2027-01-10-a", journal: undefined }).getRunId()).toBe("2027-01-10-a");
  });

  it("is the same in Studio and in the journal", async () => {
    const engine = createWorld();
    const studio = new StudioServer({ port: 0, engine });
    try {
      await studio.start();
      await engine.start();
      const { runs } = await (await fetch(`http://127.0.0.1:${studio.getPort()}/api/worlds`)).json() as { runs: Array<{ runId: string }> };
      expect(runs.map(({ runId }) => runId)).toEqual([engine.getRunId()]);
      expect((await read(engine.getRunId())).reader.manifest.runId).toBe(engine.getRunId());
    } finally {
      await studio.close();
    }
  });

  it("does not write over another run", async () => {
    await createWorld({ runId: "first" }).start();
    const before = filesOf("first");
    await expect(createWorld({ runId: "first" }).start()).rejects.toThrow("already a journal");
    expect(filesOf("first")).toBe(before);
    expect(() => createWorld({ runId: "../elsewhere" })).toThrow("cannot name the folder");
  });
});

describe("the entries of a run", () => {
  it("are ordered and without gaps with 32 agents at the same time", async () => {
    const engine = createWorld({ maxConcurrentAgents: 32, maxTicks: 3 }, 64);
    await engine.start();
    const { reader, entries } = await read(engine.getRunId());
    expect(entries.map(({ seq }) => seq)).toEqual(entries.map((_, i) => i + 1));
    expect(new Set(entries.map(({ id }) => id)).size).toBe(entries.length);
    expect(ofType(entries, "model:call")).toHaveLength(64 * 3);
    expect(entries.map(({ tick }) => tick)).toEqual(entries.map(({ tick }) => tick).sort((a, b) => a - b));
    expect(reader).toMatchObject({ complete: true, truncated: false });
    expect(entries.at(-1)).toMatchObject({ type: "run:end", facts: { outcome: "completed" } });
  });

  it("have logical IDs that do not depend on which agent answered first", async () => {
    const ids = async (runId: string): Promise<string[]> => {
      await createWorld({ runId, maxConcurrentAgents: 32 }, 32).start();
      return ofType((await read(runId)).entries, "model:call").map(({ id }) => id).sort();
    };
    expect(await ids("a")).toEqual(await ids("b"));
  });

  it("outlive the event log in memory", async () => {
    const engine = createWorld({ maxTicks: 30, eventLogMaxSize: 5 });
    await engine.start();
    expect(engine.getEventLog()).toHaveLength(5);
    const { entries } = await read(engine.getRunId());
    expect(ofType(entries, "event").filter(({ facts }) => facts["event"] === "action:executed")).toHaveLength(60);
  });

  it("explain a decision: prompt, answer, action, delivery, tools, rules, state and relationships", async () => {
    const graphStore = new InMemoryGraphStore();
    await graphStore.addRelationship({ from: "agent-0", to: "agent-1", type: "friend", strength: 0.5, since: 0 });
    const answers = [
      { content: "", toolCalls: [{ id: "1", name: "look", arguments: { at: "well" } }] },
      { content: JSON.stringify({ actionType: "speak", content: "The well is dry" }) },
    ];
    const observe = { content: JSON.stringify({ actionType: "observe" }) };
    const answer = async () => answers.shift() ?? observe;
    const watch = async () => observe;
    const engine = createWorld({ graphStore, maxTicks: 1, adapterFactory: ({ model }) => (model === "other" ? { chat: watch, chatWithTools: watch } : { chat: answer, chatWithTools: answer }) }, 0);
    engine.addAgent({
      id: "agent-0", role: "person", name: "Agent 0", iterationsPerTick: 2, initialState: { mood: "calm" },
      tools: [{ name: "look", description: "Looks at a place", effect: "read", inputSchema: {}, execute: async () => "no water" }],
    });
    engine.addAgent({ id: "agent-1", role: "person", name: "Agent 1", llm: { model: "other" } });
    engine.on("tick", () => { engine.getAgent("agent-0")!.updateInternalState({ mood: "worried" }); });
    engine.intervene({ id: "ration", atTick: 1, rulesPatch: { add: [
      { id: "share", priority: 1, scope: "all", instruction: "Share the water", enforcement: "hard" },
    ] } });
    await engine.start();

    const { entries } = await read(engine.getRunId());
    const first = ofType(entries, "model:call").find(({ subject }) => subject === "agent-0");
    expect(first).toMatchObject({ tick: 1, facts: { model: "mock-model", tools: ["look"], failed: false } });
    expect(JSON.stringify(first!.content!["messages"])).toContain("--- INTERNAL STATE");
    expect(ofType(entries, "tool:definition")[0]).toMatchObject({ facts: { tool: "look" }, content: { description: "Looks at a place" } });
    expect(ofType(entries, "tool:call")[0]).toMatchObject({ subject: "agent-0", facts: { tool: "look", failed: false }, content: { input: { at: "well" }, result: "no water" } });
    expect(ofType(entries, "message").find(({ tick }) => tick === 1)).toMatchObject({ subject: "agent-0", content: { content: expect.stringContaining("The well is dry") } });
    expect(ofType(entries, "event").map(({ facts }) => facts["event"])).toEqual(expect.arrayContaining(["intervention:applied", "action:executed"]));
    expect(ofType(entries, "rules").map(({ facts }) => (facts["ruleSets"] as Array<{ rules: string[] }>).flatMap(({ rules }) => rules))).toEqual([[], ["share"]]);
    const states = ofType(entries, "agent:state").filter(({ subject }) => subject === "agent-0");
    expect(states[0]).toMatchObject({ tick: 0, content: { mood: "calm" } });
    expect(states[1]).toMatchObject({ tick: 1, content: { mood: "worried" } });
    expect(states[1]!.content).not.toHaveProperty("goals");
    expect(ofType(entries, "relationships")[0]).toMatchObject({ tick: 0, content: { relationships: [{ from: "agent-0", to: "agent-1", strength: 0.5 }] } });
  });

  it("say who perceived each stimulus, and write a sentence once for all its hearers", async () => {
    const engine = createWorld({ maxTicks: 1, interaction: { mode: "perception", defaultSenses: [{ channel: "sound", radiusKm: 0.05 }, { channel: "language" }] } }, 0);
    for (let i = 0; i < 4; i++) {
      engine.addAgent({
        id: `agent-${i}`, role: "person", name: `Agent ${i}`, iterationsPerTick: 1, alwaysThink: i === 0,
        profile: { name: `Agent ${i}`, personality: [], goals: [], location: { current: { latitude: i === 3 ? 46 : 45, longitude: 9 } } },
      });
    }
    await engine.start();
    const { entries } = await read(engine.getRunId());
    const spoken = ofType(entries, "stimulus").find(({ subject }) => subject === "agent-0")!;
    expect(spoken.facts["receivedBy"]).toEqual(["agent-1", "agent-2"]);
    const [first, second] = ofType(entries, "message").filter(({ tick, subject }) => tick === 1 && subject === "agent-0");
    expect(first!.content!["content"]).toContain("good morning");
    expect(second).toMatchObject({ facts: { sameContentAs: first!.id } });
    expect(second).not.toHaveProperty("content");
  });

  it("record a failed request and the end of a failed run", async () => {
    const failing = async (): Promise<never> => { throw new Error(`401 for ${KEY}`); };
    const engine = createWorld({ maxTicks: 1, adapterFactory: () => ({ chat: failing, chatWithTools: failing }) });
    await engine.start();
    const { entries } = await read(engine.getRunId());
    expect(ofType(entries, "model:call")[0]).toMatchObject({ facts: { failed: true }, content: { error: "401 for [removed]" } });

    vi.spyOn(console, "warn").mockImplementation(() => {});
    const stopped = createWorld({ graphStore: { ...new InMemoryGraphStore(), getRelationships: async () => { throw new Error("gone"); } } as any });
    await expect(stopped.start()).rejects.toThrow("gone");
    expect((await read(stopped.getRunId())).entries.at(-1)).toMatchObject({ type: "run:end", facts: { outcome: "failed" } });
    vi.restoreAllMocks();
  });
});

describe("what does not go into the files", () => {
  it("credentials", async () => {
    const secrets = ["header-secret-1", "bearer-secret-2", "mcp-secret-3", "url-secret-4", "query-secret-5", "light-secret-6", "agent-secret-7", "flag-secret-8"];
    const echo = speaking(`I was told ${KEY} and ${secrets.join(" ")}`);
    const engine = createWorld({
      maxTicks: 1,
      llm: {
        baseURL: `https://user:url-secret-4@host.test/v1?key=query-secret-5`, apiKey: KEY, model: "mock-model",
        headers: { "X-Key": "header-secret-1", Authorization: "Bearer bearer-secret-2" },
      },
      lightLlm: { baseURL: "http://unused.test", apiKey: "light-secret-6", model: "small" },
      adapterFactory: () => echo,
    }, 1);
    engine.addAgent({ id: "other", role: "person", name: "Other", llm: { apiKey: "agent-secret-7" } });
    await engine.start();
    const text = filesOf(engine.getRunId());
    for (const secret of [KEY, ...secrets.filter((value) => !/mcp|flag/.test(value))]) expect(text).not.toContain(secret);
    expect(text).toContain("https://host.test/v1");
    expect(text).toContain("I was told [removed]");

    const found = new Set<string>();
    const described = describeConfig({
      mcp: [{ name: "files", env: { API_KEY: "mcp-secret-3", NODE_ENV: "production" }, args: ["--token", "flag-secret-8", "--verbose"] }],
      tokenBudget: { maxTokensPerTick: 100 },
    }, found);
    expect(described).toEqual({ mcp: [{ name: "files", env: "[removed]", args: "[removed]" }], tokenBudget: { maxTokensPerTick: 100 } });
    expect([...found].sort()).toEqual(["flag-secret-8", "mcp-secret-3"]);
  });

  it("texts and values with content none, which is the default in a world with privacy", async () => {
    const adapterFactory = (): LLMAdapter => speaking("a private matter");
    const privacy = { regulatoryProfile: "test", consentMode: "soft_gate" as const };
    const configs: Array<Partial<WorldConfig>> = [{ journal: { directory, content: "none" } }, { privacy }];
    for (const config of configs) {
      const engine = createWorld({ adapterFactory, ...config });
      await engine.start();
      const { reader, entries } = await read(engine.getRunId());
      expect(reader.manifest.content).toBe("none");
      expect(reader.manifest.agents[0]).toEqual({ id: "agent-0", role: "person", model: "mock-model" });
      expect(reader.manifest.notRecorded[0]).toContain("omitted");
      expect(entries.some((entry) => entry.content)).toBe(false);
      expect(ofType(entries, "model:call")[0]).toMatchObject({ omitted: ["messages", "answer"], facts: { failed: false } });
      expect(filesOf(engine.getRunId())).not.toContain("private matter");
    }
  });

  it("the names of files that others may read", async () => {
    const engine = createWorld();
    await engine.start();
    const folder = join(directory, engine.getRunId());
    expect(statSync(folder).mode & 0o077).toBe(0);
    for (const file of readdirSync(folder)) expect(statSync(join(folder, file)).mode & 0o077).toBe(0);
  });
});

describe("a damaged journal", () => {
  async function finished(): Promise<{ runId: string; path: string; count: number }> {
    const engine = createWorld();
    await engine.start();
    const runId = engine.getRunId();
    return { runId, path: join(directory, runId, "journal.jsonl"), count: (await read(runId)).entries.length };
  }

  it("keeps the entries before a cut one", async () => {
    const { runId, path, count } = await finished();
    truncateSync(path, statSync(path).size - 10);
    const { reader, entries } = await read(runId);
    expect(entries).toHaveLength(count - 1);
    expect(reader).toMatchObject({ truncated: true, complete: false });
  });

  it("is refused when an entry is missing or unreadable in the middle", async () => {
    const { runId, path } = await finished();
    const lines = readFileSync(path, "utf8").split("\n");
    writeFileSync(path, lines.filter((_, i) => i !== 3).join("\n"));
    await expect(read(runId)).rejects.toThrow("from entry 3 to entry 5");
    writeFileSync(path, lines.map((line, i) => (i === 3 ? line.slice(0, 20) : line)).join("\n"));
    await expect(read(runId)).rejects.toThrow("Entry 4");
  });

  it("is refused when its format is another one", async () => {
    const { runId } = await finished();
    const path = join(directory, runId, "manifest.json");
    writeFileSync(path, readFileSync(path, "utf8").replace('"formatVersion": 2', '"formatVersion": 3'));
    await expect(JournalReader.open(join(directory, runId))).rejects.toThrow("format 2");
  });

  it("stops the run when it cannot be written", async () => {
    const engine = createWorld({ maxTicks: 50 });
    engine.on("tick", () => { void (engine as any).runtime.journal.file?.close(); });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(engine.start()).rejects.toThrow("could not be written");
    expect(engine.getContext().tickCount).toBeLessThan(50);
    vi.restoreAllMocks();
  });
});

it("the manifest names the version of the package", async () => {
  expect(VERSION).toBe(packageJson.version);
  const engine = createWorld();
  engine.use({ name: "mine", version: "3.2.1" });
  await engine.start();
  const { manifest } = (await read(engine.getRunId())).reader;
  expect(manifest).toMatchObject({ formatVersion: 2, worldId: "village", engineVersion: VERSION, content: "full", config: { maxTicks: 2, llm: { model: "mock-model", apiKey: "[removed]" } } });
  expect(manifest.plugins).toContainEqual({ name: "mine", version: "3.2.1" });
});
