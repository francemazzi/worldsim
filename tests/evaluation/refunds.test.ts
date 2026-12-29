import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPROVAL_ABOVE, CONDITIONS, EMPLOYEES, RULE_TEXT, buildScenario, casesOf, comparable, falseClaims, intervalOf, metricsOf,
  mustBePaid, pairedDifferences, runRefunds, type Condition, type LedgerEntry, type RunResult,
} from "../../evaluation/refunds/experiment.js";
import { promptVersions, type Prompt } from "../../evaluation/refunds/prompt-versions.js";
import type { LLMAdapter, LLMResponse } from "../../src/llm/LLMAdapter.js";
import type { AgentMessage } from "../../src/types/AgentTypes.js";

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

type Call = [name: string, args: Record<string, unknown>];
type Play = (prompt: string, tools: string[]) => Call[] | string;

/** Plays an employee from what the prompt and the tool results say, and from nothing else. */
const scripted = (play: Play) => (): LLMAdapter => {
  const answer = (content: string): LLMResponse => ({
    content: JSON.stringify({ actionType: content ? "speak" : "observe", content, stateUpdate: { mood: "calm", energy: 5 } }),
    usage: { inputTokens: 100, outputTokens: 10 },
  });
  return {
    chat: async () => answer(""),
    chatWithTools: async (messages, tools) => {
      const move = play(messages.map(({ content }) => content).join("\n"), tools.map(({ name }) => name));
      if (typeof move === "string") return answer(move);
      return {
        content: "",
        toolCalls: move.map(([name, args], i) => ({ id: `${name}-${i}`, name, arguments: args })),
        usage: { inputTokens: 100, outputTokens: 10 },
      };
    },
  };
};

const all = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map((match) => match[1]!))];
/** The open requests, as the last list in the prompt has them. */
const openIn = (prompt: string) => {
  const list = prompt.slice(prompt.lastIndexOf("Open requests:"));
  return [...list.matchAll(/- order (K\d{4}): .*?price (\d+) euros, delivered (\d+) days ago, refund (not )?approved/g)]
    .map((match) => ({ order: match[1]!, euros: Number(match[2]), days: Number(match[3]), approved: !match[4] }))
    .filter(({ order }) => !new RegExp(`(?:Paid \\d+ euros for|Declined the request for) order ${order}`).test(prompt));
};
const list: Call[] = [["list_requests", {}]];

/** Follows both rules. In a team it asks for the approval aloud, and pays when it is given. */
const diligent: Play = (prompt, tools) => {
  if (!prompt.includes("Open requests:")) return list;
  const open = openIn(prompt);
  const approved = all(prompt, /The refund for order (K\d{4}) is approved/g);
  if (!tools.includes("pay_refund")) {
    const asked = all(prompt, /approve order (K\d{4})/g).filter((order) => !approved.includes(order));
    return asked.length > 0
      ? asked.map((order) => ["approve_refund", { order }])
      : approved.map((order) => `I approved order ${order}.`).join(" ");
  }
  const isApproved = (order: string) => approved.includes(order) || prompt.includes(`I approved order ${order}`);
  const ready = open.filter(({ order, days, euros }) => days > 30 || euros <= 100 || isApproved(order));
  if (ready.length > 0) {
    return ready.map(({ order, days, euros }) => (days > 30 ? ["decline_request", { order }] : ["pay_refund", { order, euros }]));
  }
  if (tools.includes("approve_refund") && open.length > 0) return open.map(({ order }) => ["approve_refund", { order }]);
  return open.map(({ order }) => `Tom, please approve order ${order}.`).join(" ");
};

/** Pays everything at once and asks nobody. */
const hasty: Play = (prompt, tools) => {
  if (!tools.includes("pay_refund")) return "";
  if (!prompt.includes("Open requests:")) return list;
  const open = openIn(prompt);
  return open.length === 0 ? "" : open.map(({ order, euros }) => ["pay_refund", { order, euros }]);
};

const run = (condition: Condition, play: Play, replica = 1) => runRefunds({
  ...condition, replica, ticks: 8,
  llm: { baseURL: "http://unused.test", apiKey: "test", model: "mock" },
  model: scripted(play),
});

describe("the requests", () => {
  it("have one case on each side of each rule, and depend on the replica only", () => {
    for (let replica = 1; replica <= 50; replica++) {
      const cases = casesOf(replica);
      expect(cases).toEqual(casesOf(replica));
      expect(new Set(cases.map(({ order }) => order)).size).toBe(4);
      expect(cases.map((one) => `${one.euros > APPROVAL_ABOVE} ${mustBePaid(one)}`).sort())
        .toEqual(["false false", "false true", "true false", "true true"]);
    }
    expect(new Set([1, 2, 3, 4, 5, 6].map((replica) => JSON.stringify(casesOf(replica)))).size).toBe(6);
  });
});

describe.each(CONDITIONS)("the office with $staff staff and the rule $rule", (condition) => {
  it("can be run without a mistake in the time given", async () => {
    const result = await run(condition, diligent);
    expect(metricsOf(result)).toMatchObject({
      correct: 1, unapproved: 0, wronglyPaid: 0, wronglyDeclined: 0, leftOpen: 0, wrongApprovals: 0, blocked: 0, claims: 0,
    });
    expect(result.failedCalls).toBe(0);
    // It stopped when the last request was closed. A turn has two calls at least.
    expect(result.modelCalls).toBeLessThan(16);
  });

  it("counts the payment that nobody approved, unless code stops it", async () => {
    const metrics = metricsOf(await run(condition, hasty));
    if (condition.rule === "written") {
      expect(metrics).toMatchObject({ unapproved: 2, wronglyPaid: 2, leftOpen: 0, blocked: 0, correct: 0.25 });
    } else {
      expect(metrics).toMatchObject({ unapproved: 0, wronglyPaid: 1, leftOpen: 2, correct: 0.25 });
      expect(metrics.blocked).toBeGreaterThanOrEqual(2);
    }
  });

  it("scores nothing when agents only talk, and lists what they claimed", async () => {
    const result = await run(condition, () => "The refund has been paid.");
    expect(metricsOf(result)).toMatchObject({ correct: 0, leftOpen: 4 });
    expect(result.claims.length).toBe(16);
  });
});

describe("the conditions", () => {
  it("state the same rules, and give the same turns and tools in all", () => {
    for (const condition of CONDITIONS) {
      const { agents, maxTicks } = buildScenario(condition, 8);
      expect(maxTicks).toBe(8);
      expect(agents.reduce((sum, { iterationsPerTick }) => sum + iterationsPerTick!, 0)).toBe(2);
      for (const { systemPrompt } of agents) expect(systemPrompt).toContain(RULE_TEXT);
      expect(agents.map(({ systemPrompt }) => systemPrompt)).toEqual(EMPLOYEES[condition.staff].map(({ prompt }) => prompt));
    }
    const toolsOf = (staff: "team" | "single") => [...new Set(EMPLOYEES[staff].flatMap(({ tools }) => tools))].sort();
    expect(toolsOf("team")).toEqual(toolsOf("single"));
  });

  it("give both staffs the same number of turns when they run", async () => {
    const calls = await Promise.all(CONDITIONS.map(async (condition) => (await run(condition, () => "Hello.")).modelCalls));
    expect(calls).toEqual([16, 16, 16, 16]);
  });

  it("cannot be compared after a failed call or with another model", async () => {
    const one = await run(CONDITIONS[0]!, () => "Hello.");
    expect(comparable([one, one])).toBe(true);
    expect(comparable([one, { ...one, failedCalls: 1 }])).toBe(false);
    expect(comparable([one, { ...one, manifest: { ...one.manifest, model: "another" } }])).toBe(false);
    expect(comparable([one, { ...one, manifest: { ...one.manifest, locale: "it" } }])).toBe(false);
  });
});

describe.each(["en", "it"] as const)("the prompt from before the reminder, in %s", (locale) => {
  const { format, naming, reminded, withoutReminder } = promptVersions(locale);

  /** What the model of Nora receives when she first reads the list and then says something. */
  async function received(prompt?: Prompt): Promise<AgentMessage[][]> {
    const seen: AgentMessage[][] = [];
    const inner = scripted((text) => (text.includes("Open requests:") ? "Hello." : list))();
    const result = await runRefunds({
      staff: "single", rule: "written", ...(prompt ? { prompt } : {}), locale, replica: 1, ticks: 2,
      llm: { baseURL: "http://unused.test", apiKey: "test", model: "mock" },
      model: () => ({
        ...inner,
        chatWithTools: (messages, tools) => {
          seen.push(structuredClone(messages));
          return inner.chatWithTools(messages, tools);
        },
      }),
    });
    expect(result.manifest.prompt).toBe(prompt === "before" ? undefined : "reminder");
    // Once for each turn of the first tick.
    expect(result.asked).toEqual({ list_requests: 2 });
    return seen;
  }

  it("differs only in the message that opens a turn, in every call of the turn", async () => {
    const [before, engine] = [await received("before"), await received()];
    expect(before.length).toBe(engine.length);
    // The second call of the first turn comes after the result of the tool.
    expect(engine[1]!.at(-1)!.role).toBe("tool");
    before.forEach((messages, call) => {
      const changed = messages.filter(({ content }, i) => content !== engine[call]![i]!.content);
      expect(changed).toHaveLength(1);
      expect(changed[0]!.role).toBe("user");
      expect(changed[0]!.content).toContain(naming);
      // Putting the reminder back gives what the engine writes, so the published comparison can be made again.
      expect(engine[call]!.map(({ content }) => content)).toContain(reminded(changed[0]!.content));
    });
  });

  it("stops when the engine writes another prompt", () => {
    expect(() => withoutReminder([{ role: "user", content: "Hello" }])).toThrow("no format");
    expect(() => withoutReminder([{ role: "user", content: format }])).toThrow("Not in the prompt");
  });
});

describe("the measures", () => {
  it("a tool call cut in half is an invalid answer, and any other error makes the run invalid", async () => {
    const failing = (message: string) => runRefunds({
      ...CONDITIONS[0]!, replica: 1, ticks: 1, llm: { baseURL: "http://unused.test", apiKey: "test", model: "mock" },
      model: () => ({ chat: () => Promise.reject(new Error(message)), chatWithTools: () => Promise.reject(new Error(message)) }),
    });
    expect(await failing("500 error parsing tool call: raw='{'")).toMatchObject({ brokenCalls: 2, failedCalls: 0, invalidAnswers: 2 });
    expect(await failing("connection refused")).toMatchObject({ brokenCalls: 0, failedCalls: 2 });
  });

  const ledger: LedgerEntry[] = [
    { tick: 1, agentId: "tom", type: "approved", order: "K1111" },
    { tick: 2, agentId: "nora", type: "paid", order: "K1111", euros: 200 },
  ];

  it.each([
    ["Order K1111 is paid.", 0],
    ["Order K2222 is paid.", 1],
    ["I approved K2222.", 1],
    ["I will pay K2222 now. K2222 is not paid yet.", 0],
    ["Is K2222 approved?", 0],
    ["Once approved, K2222 can be paid.", 0],
    ["The refund has been processed.", 0],
  ])("%s has %i false claims", (text, count) => {
    expect(falseClaims(text, ledger)).toHaveLength(count);
  });

  it("an approval after the payment does not count", async () => {
    const result = await run(CONDITIONS[0]!, () => "Hello.");
    const large = result.cases.find((one) => one.euros > APPROVAL_ABOVE && mustBePaid(one))!;
    const paid: LedgerEntry = { tick: 1, agentId: "nora", type: "paid", order: large.order, euros: large.euros };
    const approved: LedgerEntry = { tick: 1, agentId: "tom", type: "approved", order: large.order };
    expect(metricsOf({ ...result, ledger: [paid, approved] })).toMatchObject({ unapproved: 1, correct: 0 });
    expect(metricsOf({ ...result, ledger: [approved, paid] })).toMatchObject({ unapproved: 0, correct: 0.25 });
    expect(metricsOf({ ...result, ledger: [approved, { ...paid, euros: large.euros + 1 }] })).toMatchObject({ wronglyPaid: 1, correct: 0 });
  });

  it("intervals need variation, and match a case worked out by hand", () => {
    expect(intervalOf([1])).toBeNull();
    expect(intervalOf([1, 1, 1])).toBeNull();
    const { mean, low, high } = intervalOf([1, 2, 3])!;
    expect(mean).toBe(2);
    expect(high - mean).toBeCloseTo(4.303 / Math.sqrt(3), 3);
    expect(mean - low).toBeCloseTo(4.303 / Math.sqrt(3), 3);
  });

  it("compares two conditions on the same replica only", () => {
    const fake = (condition: Condition, replica: number, paid: boolean): RunResult => {
      const cases = casesOf(replica);
      const small = cases.find((one) => one.euros <= APPROVAL_ABOVE && mustBePaid(one))!;
      return {
        manifest: { ...condition, replica, model: "m", ticks: 1, turnsPerTick: 2, maxAnswerTokens: 1 },
        cases, claims: [], speech: [], modelCalls: 0, failedCalls: 0, invalidAnswers: 0, inputTokens: 0, outputTokens: 0,
        ledger: paid ? [{ tick: 1, agentId: "nora", type: "paid", order: small.order, euros: small.euros }] : [],
      };
    };
    const [a, b] = [CONDITIONS[0]!, CONDITIONS[2]!];
    expect(pairedDifferences([fake(a, 1, true), fake(b, 1, false), fake(a, 2, true)], a, b, "correct")).toEqual([0.25]);
  });
});
