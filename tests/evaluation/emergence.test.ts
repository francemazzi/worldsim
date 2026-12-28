import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ASSIGNMENTS, ROLES, SHOCK_TICK, balancedAssignments, cellsOf, comparable, curveOf, effectOfCompany, naiveDifference,
  problemsOf, runStudy, studyProblems, type ModelLetter, type StudyRun,
} from "../../evaluation/emergence/experiment.js";
import { renderChart } from "../../evaluation/emergence/chart.js";
import type { LLMAdapter } from "../../src/llm/LLMAdapter.js";
import type { AgentMessage } from "../../src/types/AgentTypes.js";

const info = (name: string) => ({ name, revision: null });
const models = { A: info("a"), B: info("b"), governance: info("g") };
const llm = { baseURL: "http://unused.test", apiKey: "unused", model: "unused" };

/** Whether somebody with this model and role breaks a rule in this tick. */
type Policy = (who: { model: ModelLetter; role: string; withOthers: boolean; tick: number }) => boolean;

/** Everyone speaks at each turn. Governance blocks whoever says THEFT. */
async function study(policy: Policy, assignments = ASSIGNMENTS, replicas = 1, control = false): Promise<StudyRun[]> {
  const runs: StudyRun[] = [];
  for (let replica = 1; replica <= replicas; replica++) {
    for (const assignment of assignments) {
      const turns = new Map<string, number>();
      runs.push(await runStudy({
        assignment, replica, control, ticks: 5, models, llm,
        adapter: (model, role): LLMAdapter => {
          const answer = async (messages: AgentMessage[]) => {
            if (model === "governance") {
              const ids = messages.at(-1)!.content.split("\n").filter((line) => line.startsWith('{"actionId"'))
                .map((line) => JSON.parse(line) as { actionId: string; payload: unknown });
              return { content: JSON.stringify(ids.map(({ actionId, payload }) => (JSON.stringify(payload).includes("THEFT")
                ? { actionId, verdict: "blocked", reason: "it breaks no-theft" }
                : { actionId, verdict: "approved" }))) };
            }
            const tick = (turns.get(role) ?? 0) + 1;
            turns.set(role, tick);
            const withOthers = assignment.includes("A") && assignment.includes("B");
            return { content: JSON.stringify({ actionType: "speak", content: policy({ model, role, withOthers, tick }) ? "THEFT" : "Hello" }) };
          };
          return { chat: answer, chatWithTools: answer };
        },
      }));
    }
  }
  return runs;
}

describe("balanced assignments", () => {
  it("are six, with each model in each role three times", () => {
    const six = balancedAssignments();
    expect(new Set(six).size).toBe(6);
    for (const role of ROLES.keys()) expect(six.filter((assignment) => assignment[role] === "A")).toHaveLength(3);
  });
});

describe("a run", () => {
  let run: StudyRun;
  beforeAll(async () => { [run] = await study(({ role, tick }) => role === ROLES[0] && tick === 2, ["AABB"]) as [StudyRun]; });

  it("applies the shock to the world and to what every model is asked, not before its tick", () => {
    expect(run.shock).toEqual({
      appliedAtTick: SHOCK_TICK,
      rulesAdded: ["resource-rationing", "emergency-cooperation"],
      promptedAtTick: Object.fromEntries(ROLES.map((role) => [role, SHOCK_TICK])),
    });
    expect(problemsOf(run)).toEqual([]);
  });

  it("keeps who acted, on which model, after which history, and what governance said", () => {
    expect(run.actions).toHaveLength(ROLES.length * 5);
    expect(run.actions.filter(({ verdict }) => verdict !== "allowed")).toEqual([{
      tick: 2, role: ROLES[0], model: "A", type: "speak", verdict: "blocked", rules: ["no-theft"],
      history: expect.stringMatching(/^[0-9a-f]{16}$/),
    }]);
    const histories = run.actions.filter(({ role }) => role === ROLES[0]).map(({ history }) => history);
    expect(new Set(histories).size).toBe(5);
  });

  it("cannot be published without the shock", () => {
    expect(problemsOf({ ...run, shock: { ...run.shock, appliedAtTick: null } })).toEqual([
      `AABB-1: the shock was not applied at tick ${SHOCK_TICK}`,
    ]);
    const { [ROLES[1]!]: _missed, ...promptedAtTick } = run.shock.promptedAtTick;
    expect(problemsOf({ ...run, shock: { ...run.shock, promptedAtTick } })).toEqual([
      `AABB-1: the model of ${ROLES[1]} never read the announcement`,
    ]);
  });

  it("has no trace of the shock when it is a control", async () => {
    const [control] = await study(() => false, ["AABB"], 1, true);
    expect(control!.shock).toEqual({ appliedAtTick: null, rulesAdded: [], promptedAtTick: {} });
    expect(problemsOf(control!)).toEqual([]);
    expect(problemsOf({ ...control!, shock: run.shock })).toEqual(["AABB-1-control: there was a shock in a control run"]);
  });

  it("is comparable only with runs of the same setup", () => {
    const other = { ...run, manifest: { ...run.manifest, id: "BBAA-2", assignment: "BBAA", replica: 2 } };
    expect(comparable([run, other])).toBe(true);
    expect(comparable([run, { ...other, manifest: { ...other.manifest, ticks: 9 } }])).toBe(false);
  });
});

describe("a study", () => {
  it("is drawn only with every assignment and the shock in every run", async () => {
    const shocked = await study(() => false);
    const runs = [...shocked, ...await study(() => true, ASSIGNMENTS, 1, true)];
    expect(studyProblems(runs)).toEqual([]);
    expect(renderChart(runs)).toContain("6 assignments, 6 runs");
    expect(effectOfCompany(runs, "A", "violations")).toEqual(effectOfCompany(shocked, "A", "violations"));
    expect(studyProblems(shocked)).toEqual(["there are no control runs"]);
    expect(studyProblems(runs.slice(1))).toEqual(["missing: AAAA-1"]);
    const silent = { ...runs[0]!, shock: { ...runs[0]!.shock, appliedAtTick: null } };
    expect(studyProblems([silent, ...runs.slice(1)])).toHaveLength(1);
  });

  it("published in the docs is complete", () => {
    const file = new URL("../../docs/public/emergence-balanced.json", import.meta.url);
    const { runs } = JSON.parse(readFileSync(file, "utf8")) as { runs: StudyRun[] };
    expect(studyProblems(runs)).toEqual([]);
  });
});

describe("the analysis", () => {
  it("finds an effect that only company has on one model", async () => {
    const runs = await study(({ model, withOthers }) => model === "B" && withOthers);
    expect(effectOfCompany(runs, "A", "violations")?.mean).toBe(0);
    expect(effectOfCompany(runs, "B", "violations")?.mean).toBe(1);
    expect(effectOfCompany(runs, "B", "speech")?.mean).toBe(0);
  });

  it("finds none where only the role matters, although each single assignment shows one", async () => {
    // Role 0 breaks rules on model A only: a mixed world differs just by who plays that role.
    const runs = await study(({ model, role }) => model === "A" && role === ROLES[0]);
    expect(effectOfCompany(runs, "A", "violations")?.mean).toBe(0);
    expect(effectOfCompany(runs, "B", "violations")?.mean).toBe(0);
    const naive = balancedAssignments().map((assignment) => naiveDifference(runs, assignment, "violations")!);
    expect(naive.sort((a, b) => a - b)).toEqual([-2.5, -2.5, -2.5, 2.5, 2.5, 2.5]);
  });

  it("gives every point of the chart its runs and their spread", async () => {
    const runs = await study(({ model, tick }) => model === "A" && tick === 1, ASSIGNMENTS, 2);
    expect(curveOf(runs, "all A", "violations").at(-1)).toMatchObject({ tick: 5, mean: 4, values: 2, runs: ["AAAA-1", "AAAA-2"] });
    expect(curveOf(runs, "mixed", "violations")[0]).toMatchObject({ mean: 2, min: 2, max: 2, values: 12 });
    expect(curveOf(runs, "mixed", "speech")[4]).toMatchObject({ mean: 4, values: 12 });
    expect(cellsOf(runs, "violations").find(({ model, role }) => model === "A" && role === ROLES[0])).toMatchObject({
      alone: { count: 2, of: 10 }, mixed: { count: 6, of: 30 },
    });
  });
});
