import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { explainAction } from "../../src/index.js";
import type { ActionExplanation, AgentTool, WorldEngine } from "../../src/index.js";
import { StudioServer } from "../../src/studio/StudioServer.js";
import { entriesOf, useDirectory } from "./helpers.js";
import { FAR, recordSquare } from "./square.js";

const directory = useDirectory();
let server: StudioServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

const TOKEN = "only-for-this-test-1";
const run = (options: Parameters<typeof recordSquare>[1] = {}): Promise<WorldEngine> => recordSquare(directory(), options);

const why = (actionId: string): Promise<ActionExplanation | undefined> => explainAction(join(directory(), "run"), actionId);

describe("explainAction", () => {
  it("gives what was in the prompt, also after agents have moved", async () => {
    const prompts: Record<string, string[]> = {};
    const engine = await run({ prompts, stay: false });
    const explanation = (await why("bruno:3:1"))!;
    const ada = explanation.read.find(({ from }) => from === "ada")!;
    expect(ada).toMatchObject({ kind: "stimulus", tick: 2, actionId: "ada:2:1", content: "news 2", private: false });
    expect(prompts["bruno"]![2]).toContain("news 2");
    expect(explanation.respondsTo).toEqual({ stimulusId: ada.id, stated: false });
    const turn = (await entriesOf(join(directory(), "run"))).find(({ type, tick, subject }) => type === "turn" && tick === 3 && subject === "bruno")!;
    expect(explanation.read.map(({ id }) => id)).toEqual([...turn.facts["percepts"] as string[], ...turn.facts["messages"] as string[]]);
    expect(engine.getLocationIndex().getLocation("bruno")).toEqual(FAR);
  });

  it("goes from the source to the effect", async () => {
    await run();
    const answer = (await why("bruno:3:1"))!;
    expect(answer).toMatchObject({
      agentId: "bruno", tick: 3, actionType: "speak", payload: "bruno heard it 3", private: false,
      outcome: { tookEffect: true }, cost: { models: ["bruno"], requests: 1, inputTokens: 100, outputTokens: 7 },
    });
    expect(answer.effects.messages).toMatchObject([{ to: ["ada"], type: "speak" }]);
    expect(answer.changedInTick.map(({ id }) => id)).toEqual(["bruno"]);
    const source = (await why(answer.read.find(({ from }) => from === "ada")!.actionId!))!;
    expect(source).toMatchObject({ agentId: "ada", tick: 2, payload: "news 2" });
    expect(source.effects.messages[0]!.to).toContain("bruno");
    expect(await why("bruno:3:9")).toBeUndefined();
  });

  it("says why something was missed", async () => {
    await run({ config: { maxTicks: 3 } });
    const reasons = async (actionId: string) => Object.fromEntries((await why(actionId))!.missed.map(({ from, reason }) => [from, reason]));
    expect(await reasons("carla:3:1")).toEqual({ ada: "out_of_range", bruno: "out_of_range", dino: "out_of_range" });
    expect(await reasons("dino:3:1")).toEqual({ ada: "too_far_or_no_sense", bruno: "too_far_or_no_sense" });
    expect(await reasons("bruno:3:1")).toEqual({});
  });

  it("says what the attention of the agent left out", async () => {
    await run({ attention: { budget: 1, threshold: 0 } });
    const { read, missed } = (await why("bruno:3:1"))!;
    expect(read).toHaveLength(1);
    expect(missed.map(({ reason }) => reason)).toEqual(["attention"]);
    expect([read[0]!.from, missed[0]!.from].sort()).toEqual(["ada", "dino"]);
  });

  it("shows why an action was blocked, and that nothing followed", async () => {
    await run({ config: { governance: { mode: "enforce", checks: [({ actorId }) => (actorId === "ada" ? { verdict: "blocked", reason: "silence-rule: nobody speaks" } : undefined)] } } });
    const blocked = (await why("ada:2:1"))!;
    expect(blocked).toMatchObject({ payload: "news 2", outcome: { tookEffect: false, verdict: "blocked", reason: "silence-rule: nobody speaks" }, effects: { messages: [], tools: [] } });
    expect((await why("bruno:3:1"))!.read.map(({ from }) => from)).not.toContain("ada");
  });

  it("knows who and when in a run recorded without texts", async () => {
    await run({ config: { journal: { directory: directory(), content: "none" } } });
    const explanation = (await why("bruno:3:1"))!;
    expect(explanation).toMatchObject({ actionType: "speak", payload: undefined, effects: { messages: [{ to: ["ada"], content: undefined }] } });
    expect(explanation.read.map(({ from, tick, content }) => [from, tick, content])).toContainEqual(["ada", 2, undefined]);
    expect(JSON.stringify(explanation)).not.toContain("news");
  });
});

describe("the answer of Studio", () => {
  const ask = async (engine: WorldEngine, actionId: string, options: { token?: string; diagnostics?: boolean } = {}) => {
    server = new StudioServer({ engine, port: 0, ...options });
    await server.start();
    const headers: Record<string, string> = options.token ? { Authorization: `Bearer ${options.token}` } : {};
    const response = await fetch(`http://127.0.0.1:${server.getPort()}/api/actions/why?actionId=${actionId}`, { headers });
    const body = await response.json() as ActionExplanation & { error?: string };
    await server.close();
    server = undefined;
    return { status: response.status, body };
  };

  it("is the one of the journal", async () => {
    const engine = await run();
    const { status, body } = await ask(engine, "bruno:3:1");
    expect(status).toBe(200);
    expect(body).toEqual(JSON.parse(JSON.stringify(await why("bruno:3:1"))));
    expect(await ask(engine, "nobody:1:1")).toMatchObject({ status: 404 });
  });

  it("says what to do when the run is not recorded", async () => {
    const { status, body } = await ask(await run({ config: { journal: undefined } }), "bruno:3:1");
    expect(status).toBe(409);
    expect(body.error).toContain("--record");
  });

  it("hides private content from those who connect with a token, unless allowed", async () => {
    const whisper: AgentTool = { name: "whisper", description: "Tells one person", effect: "simulated-write", inputSchema: { type: "object" }, execute: async () => "told a secret" };
    const engine = await run({ tools: [whisper] });
    const hidden = await ask(engine, "ada:2:1", { token: TOKEN });
    expect(hidden.body).toMatchObject({ actionType: "tool_call", payload: "[private]", effects: { tools: [{ tool: "whisper", failed: false }] } });
    expect(JSON.stringify(hidden.body)).not.toContain("secret");
    const shown = await ask(engine, "ada:2:1", { token: TOKEN, diagnostics: true });
    expect(shown.body.effects.tools).toMatchObject([{ input: { text: "a secret" }, result: "told a secret" }]);
    expect((await ask(engine, "ada:2:1")).body.payload).not.toBe("[private]");
  });
});
