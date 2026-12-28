import { describe, expect, it } from "vitest";
import { BeliefsPlugin, EVIDENCE_WEIGHTS, WorldEngine } from "../../src/index.js";
import type { Belief, BeliefsOptions, LLMAdapter, WorldConfig } from "../../src/index.js";
import { InMemoryGraphStore } from "../../src/stores/InMemoryGraphStore.js";

const observe = { content: JSON.stringify({ actionType: "observe" }) };
const say = (content: string) => ({ content: JSON.stringify({ actionType: "speak", content }) });
const quiet = (): LLMAdapter => ({ chat: async () => observe, chatWithTools: async () => observe });

const PEOPLE = ["ada", "bruno", "carla"];

function createWorld(options: BeliefsOptions = {}, config: Partial<WorldConfig> = {}, initial: Record<string, Record<string, unknown>> = {}) {
  const beliefs = new BeliefsPlugin(options);
  const engine = new WorldEngine({
    worldId: "village", maxTicks: 1, llm: { baseURL: "http://unused.test", apiKey: "unused", model: "mock" }, adapterFactory: quiet, ...config,
  });
  engine.use(beliefs);
  for (const id of PEOPLE) engine.addAgent({ id, role: "person", name: id, iterationsPerTick: 1, llm: { model: id }, initialState: { beliefs: initial[id] ?? {} } });
  /** At its tick, and read by the recipient in the same one. */
  const tell = (atTick: number, from: string, to: string[], text: string) =>
    engine.intervene({ id: `${from}-${atTick}-${text}`, atTick, privateMessage: { from, to, text } });
  const heard = (agentId: string, text: string): string => beliefs.evidenceOf(agentId).find((one) => one.text === text)!.id;
  return { engine, beliefs, tell, heard };
}

const accepted = (result: Belief | { error: string }): Belief => {
  if ("error" in result) throw new Error(result.error);
  return result;
};

describe("a belief", () => {
  it("rests on evidence the agent received: who said it, when, and what", async () => {
    const { engine, beliefs, tell, heard } = createWorld({}, { maxTicks: 3 });
    tell(2, "ada", ["bruno"], "The well is dry");
    await engine.start();
    const belief = accepted(await beliefs.believe("bruno", { subject: "well", claim: "it is dry", evidenceIds: [heard("bruno", "The well is dry")] }));
    expect(belief).toMatchObject({ agentId: "bruno", subject: "well", claim: "it is dry", sourceAgentId: "ada", acquiredAtTick: 3, contradictedBy: [] });
    expect(beliefs.evidenceOf("bruno")).toEqual([{ id: belief.evidenceIds[0], kind: "told", tick: 2, speakerId: "ada", text: "The well is dry" }]);
    expect(belief.confidence).toBeCloseTo(EVIDENCE_WEIGHTS.told);
  });

  it("is refused without evidence, or with evidence of somebody else", async () => {
    const { engine, beliefs, tell, heard } = createWorld();
    tell(1, "ada", ["bruno"], "The well is dry");
    await engine.start();
    const known = heard("bruno", "The well is dry");
    const base = { subject: "well", claim: "it is dry" };
    expect(await beliefs.believe("carla", { ...base, evidenceIds: [known] })).toEqual({ error: `Non hai mai sentito né visto: ${known}.` });
    expect(await beliefs.believe("bruno", { ...base, evidenceIds: [known, "invented"] })).toEqual({ error: "Non hai mai sentito né visto: invented." });
    expect(await beliefs.believe("bruno", { ...base, evidenceIds: [] })).toHaveProperty("error");
    expect(await beliefs.believe("bruno", { ...base, evidenceIds: [known], contradicts: ["carla/belief/1"] })).toHaveProperty("error");
    for (const input of [undefined, {}, { ...base, evidenceIds: "x" }, { ...base, subject: 1, evidenceIds: [known] }]) {
      expect(await beliefs.tools.find(({ name }) => name === "form_belief")!.execute(input, { ...engine.getContext(), metadata: { currentAgentId: "bruno" } })).toHaveProperty("error");
    }
    expect(PEOPLE.flatMap((id) => beliefs.beliefsOf(id))).toEqual([]);
  });

  it("can be false without changing the fact, which no agent is told", async () => {
    const { engine, beliefs, tell, heard } = createWorld();
    beliefs.setFact("well", "It is full");
    tell(1, "ada", ["bruno"], "The well is dry");
    await engine.start();
    const belief = accepted(await beliefs.believe("bruno", { subject: "Well", claim: "it is dry", evidenceIds: [heard("bruno", "The well is dry")] }));
    expect(beliefs.isTrue(belief)).toBe(false);
    expect(beliefs.isTrue({ subject: "well", claim: "it is  FULL" })).toBe(true);
    expect(beliefs.isTrue({ subject: "road", claim: "closed" })).toBeUndefined();
    expect(beliefs.factAbout("well")).toBe("It is full");
    const ctx = { ...engine.getContext(), metadata: { currentAgentId: "bruno" } };
    for (const tool of beliefs.tools.slice(0, 2)) expect(JSON.stringify(await tool.execute({}, ctx))).not.toContain("full");
  });
});

describe("confidence", () => {
  it("grows with independent sources and not with repetition", async () => {
    const { engine, beliefs, tell } = createWorld({}, { maxTicks: 2 });
    tell(1, "ada", ["bruno"], "The well is dry");
    tell(2, "ada", ["bruno"], "I say it again: dry");
    tell(2, "carla", ["bruno"], "No water in the well");
    await engine.start();
    const [first, again, other] = beliefs.evidenceOf("bruno").map(({ id }) => id);
    const about = (...evidenceIds: string[]) => ({ subject: "well", claim: "dry", evidenceIds });
    expect(accepted(await beliefs.believe("bruno", about(first!))).confidence).toBeCloseTo(0.3);
    expect(accepted(await beliefs.believe("bruno", about(again!))).confidence).toBeCloseTo(0.3);
    const belief = accepted(await beliefs.believe("bruno", about(other!)));
    expect(belief.confidence).toBeCloseTo(1 - 0.7 * 0.7);
    expect(belief.evidenceIds).toEqual([first, again, other]);
    expect(beliefs.beliefsOf("bruno")).toHaveLength(1);
    expect(beliefs.historyOf(belief.id).map(({ because }) => because)).toEqual([[first], [other]]);
  });

  it("depends on the trust in who speaks, or on a rule of your own", async () => {
    const graphStore = new InMemoryGraphStore();
    await graphStore.addRelationship({ from: "bruno", to: "ada", type: "trusts", strength: 0.5, since: 0, lastDecay: 1 });
    for (const [options, expected] of [[{}, 0.6], [{ weigh: (_evidence, _agentId, trust) => trust / 5 }, 0.1]] as Array<[BeliefsOptions, number]>) {
      const { engine, beliefs, tell, heard } = createWorld(options, { graphStore });
      tell(1, "ada", ["bruno"], "The well is dry");
      await engine.start();
      const { confidence } = accepted(await beliefs.believe("bruno", { subject: "well", claim: "dry", evidenceIds: [heard("bruno", "The well is dry")] }));
      expect(confidence).toBeCloseTo(expected, 1);
    }
  });

  it("falls on both sides of a contradiction, which stays linked and traceable", async () => {
    const { engine, beliefs, tell, heard } = createWorld();
    tell(1, "ada", ["bruno"], "The well is dry");
    tell(1, "carla", ["bruno"], "I drank from it today");
    await engine.start();
    const dry = accepted(await beliefs.believe("bruno", { subject: "well", claim: "dry", evidenceIds: [heard("bruno", "The well is dry")] }));
    const full = accepted(await beliefs.believe("bruno", { subject: "well", claim: "has water", evidenceIds: [heard("bruno", "I drank from it today")], contradicts: [dry.id] }));
    const [before, after] = [dry, beliefs.beliefsOf("bruno")[0]!];
    expect(after.contradictedBy).toEqual([full.id]);
    expect(full.contradictedBy).toEqual([dry.id]);
    // 0.3 × 0.7 / (1 − 0.3 × 0.3)
    expect(after.confidence).toBeCloseTo(0.2308, 4);
    expect(full.confidence).toBeCloseTo(after.confidence);
    expect(after.confidence).toBeLessThan(before.confidence);
    expect(beliefs.historyOf(dry.id)).toEqual([
      { tick: 1, confidence: before.confidence, because: dry.evidenceIds },
      { tick: 1, confidence: after.confidence, because: [full.id] },
    ]);
    expect([dry, full].map(({ id }) => beliefs.trace(id)[0]!.evidence!.speakerId)).toEqual(["ada", "carla"]);
  });

  it("does not depend on the order in which the two sides arrive", async () => {
    const result = async (order: string[]) => {
      const { engine, beliefs, tell, heard } = createWorld({ weigh: ({ speakerId }) => (speakerId === "ada" ? 0.8 : 0.4) });
      tell(1, "ada", ["bruno"], "dry");
      tell(1, "carla", ["bruno"], "wet");
      await engine.start();
      for (const claim of order) {
        await beliefs.believe("bruno", { subject: "well", claim, evidenceIds: [heard("bruno", claim)], contradicts: beliefs.beliefsOf("bruno").map(({ id }) => id) });
      }
      return Object.fromEntries(beliefs.beliefsOf("bruno").map(({ claim, confidence }) => [claim, confidence.toFixed(9)]));
    };
    expect(await result(["dry", "wet"])).toEqual(await result(["wet", "dry"]));
  });
});

describe("the way of a claim", () => {
  it("can be followed back across three agents to who first said it", async () => {
    /** Each one believes the first thing it hears, and tells it with its own words. */
    const words: Record<string, string> = { ada: "The bridge closes on Monday", bruno: "They close the bridge on Monday", carla: "" };
    const spoke = new Set<string>();
    const engineAndPlugin = createWorld({}, {
      maxTicks: 12,
      interaction: { mode: "perception", defaultSenses: [{ channel: "sound", radiusKm: 0.05 }, { channel: "language" }] },
      adapterFactory: ({ model }) => {
        const answer: LLMAdapter["chat"] = async (messages) => {
          if (messages.at(-1)!.role === "tool") return observe;
          const heard = /\[stimolo: ([^\]]+)\] [^"]*(ada|bruno)[^"]*dice: "([^"]+)"/.exec(messages.map(({ content }) => content).join("\n"));
          const mine = engineAndPlugin.beliefs.beliefsOf(model)[0];
          if (heard && heard[2] !== model && !mine && model !== "ada") {
            return { content: "", toolCalls: [{ id: "1", name: "form_belief", arguments: { subject: "bridge", claim: heard[3], evidenceIds: [heard[1]] } }] };
          }
          if (words[model] && !spoke.has(model) && (model === "ada" || mine)) {
            spoke.add(model);
            return say(words[model]!);
          }
          return observe;
        };
        return { chat: answer, chatWithTools: (messages) => answer(messages) };
      },
    });
    const { engine, beliefs } = engineAndPlugin;
    // In a row, 40 m apart: carla cannot hear ada.
    PEOPLE.forEach((id, i) => engine.getLocationIndex().update(id, { latitude: 45 + i * 0.00036, longitude: 9 }));
    await engine.start();

    const [belief] = beliefs.beliefsOf("carla");
    expect(belief).toMatchObject({ subject: "bridge", claim: "They close the bridge on Monday", sourceAgentId: "bruno" });
    const steps = beliefs.trace(belief!.id);
    expect(steps.map(({ agentId, evidence }) => [agentId, evidence?.speakerId, evidence?.text])).toEqual([
      ["carla", "bruno", "They close the bridge on Monday"],
      ["bruno", "ada", "The bridge closes on Monday"],
      ["ada", undefined, undefined],
    ]);
    expect(steps[0]!.evidence!.tick).toBeGreaterThan(steps[1]!.evidence!.tick);
    // The prompt shows it at the next turn.
    expect(engine.getAgent("carla")!.getInternalState().beliefs["bridge"]).toBe("They close the bridge on Monday (certezza 30%)");
  });

  it("ends when two agents only repeat each other", async () => {
    const { engine, beliefs, tell, heard } = createWorld({}, { maxTicks: 2 });
    tell(1, "ada", ["bruno"], "dry (ada)");
    await engine.start();
    const first = accepted(await beliefs.believe("bruno", { subject: "well", claim: "dry", evidenceIds: [heard("bruno", "dry (ada)")] }));
    await beliefs.onTurnInput("ada", { messages: [{ id: "back", from: "bruno", to: "ada", type: "speak", content: "dry (bruno)", tick: 2 }], percepts: [] }, engine.getContext());
    const second = accepted(await beliefs.believe("ada", { subject: "well", claim: "dry", evidenceIds: ["back"] }));
    expect(beliefs.trace(second.id).map(({ agentId }) => agentId)).toEqual(["ada", "bruno"]);
    expect(beliefs.trace(first.id).map(({ agentId }) => agentId)).toEqual(["bruno", "ada"]);
    expect(beliefs.trace("nothing")).toEqual([]);
  });
});

describe("what counts as evidence", () => {
  it("includes what the agent sees, and not a voice it does not understand", async () => {
    const { engine, beliefs } = createWorld({}, {
      maxTicks: 2,
      interaction: { mode: "perception", defaultSenses: [{ channel: "sight", radiusKm: 0.05 }, { channel: "sound", radiusKm: 0.05 }, { channel: "language", languages: ["it"] }] },
      adapterFactory: ({ model }) => {
        const chat = async () => (model === "ada" ? { content: JSON.stringify({ actionType: "speak", content: "Der Brunnen", language: "de" }) } : observe);
        return { chat, chatWithTools: chat };
      },
    });
    PEOPLE.forEach((id) => engine.getLocationIndex().update(id, { latitude: 45, longitude: 9 }));
    engine.intervene({ id: "smoke", atTick: 1, publicEvent: { text: "Smoke over the barn", channel: "sight", position: { latitude: 45, longitude: 9 } } });
    await engine.start();
    const known = beliefs.evidenceOf("bruno");
    expect(known).toMatchObject([{ kind: "perceived", text: "Smoke over the barn" }]);
    expect(known[0]).not.toHaveProperty("speakerId");
    const { confidence } = accepted(await beliefs.believe("bruno", { subject: "barn", claim: "it burns", evidenceIds: [known[0]!.id] }));
    expect(confidence).toBeCloseTo(EVIDENCE_WEIGHTS.perceived);
  });

  it("leaves out what another plugin keeps from the agent, in any order of registration", async () => {
    const { engine, beliefs } = createWorld({}, { maxTicks: 2, interaction: { mode: "perception", defaultSenses: [{ channel: "sight", radiusKm: 0.05 }] } });
    engine.use({ name: "fog", version: "1", onPerceptDelivered: async (agentId, percepts) => (agentId === "bruno" ? [] : percepts) });
    PEOPLE.forEach((id) => engine.getLocationIndex().update(id, { latitude: 45, longitude: 9 }));
    engine.intervene({ id: "smoke", atTick: 1, publicEvent: { text: "Smoke over the barn", channel: "sight", position: { latitude: 45, longitude: 9 } } });
    await engine.start();
    expect(PEOPLE.map((id) => beliefs.evidenceOf(id).length)).toEqual([1, 0, 1]);
  });

  it("is forgotten beyond a limit, except what a belief rests on", async () => {
    const { engine, beliefs } = createWorld({ maxEvidence: 3 });
    await engine.start();
    const read = (id: string) => beliefs.onTurnInput("ada", { messages: [{ id, from: "bruno", to: "ada", type: "speak", content: id, tick: 1 }], percepts: [] }, engine.getContext());
    await read("m0");
    await beliefs.believe("ada", { subject: "x", claim: "y", evidenceIds: ["m0"] });
    for (let i = 1; i <= 6; i++) await read(`m${i}`);
    expect(beliefs.evidenceOf("ada").map(({ id }) => id)).toEqual(["m0", "m4", "m5", "m6"]);
  });
});

describe("the beliefs of earlier versions", () => {
  it("are loaded from the state of each agent, and keep working there", async () => {
    const { engine, beliefs, tell, heard } = createWorld({}, {}, { ada: { well: "clean", taxes: { fair: false }, bridge: true } });
    tell(1, "bruno", ["ada"], "The well is dirty");
    await engine.start();
    expect(beliefs.beliefsOf("ada").map(({ subject, claim, confidence, acquiredAtTick }) => [subject, claim, confidence, acquiredAtTick])).toEqual([
      ["well", "clean", 0.5, 1], ["taxes", '{"fair":false}', 0.5, 1], ["bridge", "true", 0.5, 1],
    ]);
    expect(beliefs.beliefsOf("ada")[0]).not.toHaveProperty("sourceAgentId", expect.any(String));
    expect(engine.getAgent("ada")!.getInternalState().beliefs).toEqual({ well: "clean", taxes: { fair: false }, bridge: true });

    const [clean] = beliefs.beliefsOf("ada");
    await beliefs.believe("ada", { subject: "well", claim: "dirty", evidenceIds: [heard("ada", "The well is dirty")], contradicts: [clean!.id] });
    expect(engine.getAgent("ada")!.getInternalState().beliefs["well"]).toBe("clean (certezza 41%)");
    expect(beliefs.beliefsOf("bruno")).toEqual([]);
  });
});
