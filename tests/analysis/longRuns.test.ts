import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FileActionLog } from "../../src/analysis/ActionLog.js";
import { analyzeArchetypes } from "../../src/analysis/ArchetypeAnalyzer.js";
import { analyzeDialogue } from "../../src/analysis/DialogueAnalyzer.js";
import { GraphHistory } from "../../src/analysis/GraphHistory.js";
import { analyzeNetwork } from "../../src/analysis/NetworkAnalyzer.js";
import { analyzeShock } from "../../src/analysis/ShockAnalyzer.js";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import { reportGeneratorPlugin, type ReportGeneratorOptions } from "../../src/plugins/built-in/ReportGeneratorPlugin.js";
import type { AgentAction } from "../../src/types/AgentTypes.js";
import type { Relationship } from "../../src/types/GraphTypes.js";
import { reportFixture, totalsOf } from "../helpers/reportFixture.js";

describe("the analysis of a run", () => {
  it("gives the results it gave when every analyzer read all the actions", async () => {
    // Written by the analyzers as they were before issue 53.
    const expected = JSON.parse(await readFile("tests/fixtures/report-analysis.json", "utf8")) as unknown;
    const { agents, actions, conversations, snapshots, violationsByTick, ticks: totalTicks } = reportFixture();
    const people = agents.filter(({ role }) => role !== "control");
    const totals = totalsOf(actions, violationsByTick);
    const graph = historyOf(snapshots);
    expect(JSON.parse(JSON.stringify({
      archetypes: analyzeArchetypes({
        agents, questionsByAgent: totals.questionsByAgent, graphSnapshotsByTick: graph.snapshots(), totalTicks, triggerTick: 21,
      }),
      dialogue: analyzeDialogue({ speeches: totals.speeches, conversations, agentIds: people.map((a) => a.agentId) }),
      shock: analyzeShock({ triggerTick: 21, byTick: totals.byTick(), agents, totalTicks }),
      density: analyzeNetwork({
        finalRelationships: graph.at(totalTicks)!.relationships,
        snapshotsByTick: graph.snapshots(),
        nodes: people.map(({ agentId, name, role, personality }) => ({ agentId, name, role, personality })),
      }).density,
    }))).toEqual(expected);
  });

  it("reads each action a number of times that does not depend on how many agents there are", async () => {
    const readsPerAction = async (agents: number): Promise<number> => {
      let reads = 0;
      const { actions, agentIds } = reportFixture({ agents, ticks: 10 });
      // Without raw actions in the report, which are sorted: that costs a little more than linear.
      const { plugin, getReport } = generatorFor(agentIds, { actionLog: { append: async () => {}, read: async function* () {} } });
      for (const action of actions) {
        await plugin.afterCommit!(new Proxy(action, { get: (target, key) => (reads++, Reflect.get(target, key)) }), CONTEXT);
      }
      await plugin.onWorldStop!(CONTEXT, []);
      expect(getReport()!.summary.totalActions).toBe(actions.length);
      return reads / actions.length;
    };
    const [few, many] = [await readsPerAction(10), await readsPerAction(200)];
    expect(many).toBeLessThan(few * 1.2);
    expect(many).toBeLessThan(20);
  });
});

const CONTEXT = { worldId: "w", tickCount: 10, startedAt: new Date(0), metadata: {} };

function generatorFor(agentIds: string[], options: Partial<ReportGeneratorOptions> = {}) {
  const engine = new WorldEngine({ maxTicks: 10, llm: { baseURL: "http://unused", apiKey: "test", model: "m" } });
  for (const id of agentIds) engine.addAgent({ id, role: "person", name: id });
  return reportGeneratorPlugin({ engine, ...options });
}

function historyOf(snapshots: { tick: number; relationships: Relationship[] }[]): GraphHistory {
  const history = new GraphHistory();
  for (const { tick, relationships } of snapshots) history.add(tick, relationships);
  return history;
}

describe("GraphHistory", () => {
  const sorted = (relationships: Relationship[]) =>
    [...relationships].sort((a, b) => `${a.from}|${a.to}`.localeCompare(`${b.from}|${b.to}`));

  it("rebuilds the full snapshot at every tick", () => {
    const { snapshots } = reportFixture({ agents: 20, ticks: 200 });
    const history = historyOf(snapshots);
    const rebuilt = [...history.snapshots()];
    expect(rebuilt.map(({ tick }) => tick)).toEqual(snapshots.map(({ tick }) => tick));
    for (const [i, { tick, relationships }] of snapshots.entries()) {
      expect(sorted(rebuilt[i]!.relationships)).toEqual(sorted(relationships));
      expect(sorted(history.at(tick + 1)!.relationships)).toEqual(sorted(relationships));
    }
    expect(history.at(-1)).toBeUndefined();
  });

  it("keeps a relationship that does not change once", () => {
    const relationship: Relationship = { from: "a", to: "b", type: "knows", strength: 0.5, since: 0 };
    const history = historyOf([0, 5, 10].map((tick) => ({ tick, relationships: [{ ...relationship }] })));
    const kept = [...history.snapshots()].map(({ relationships }) => relationships[0]);
    expect(kept[1]).toBe(kept[0]);
    expect(kept[2]).toBe(kept[0]);
  });
});

describe("an action log", () => {
  let folder: string;
  beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), "worldsim-")); });
  afterEach(() => rm(folder, { recursive: true, force: true }));

  async function reportOf(options?: Partial<ReportGeneratorOptions>) {
    const { actions, agentIds } = reportFixture({ agents: 5, ticks: 10 });
    const { plugin, getReport } = generatorFor(agentIds, options);
    for (let tick = 1; tick <= 10; tick++) {
      await plugin.onWorldTick!(tick, CONTEXT);
      for (const action of actions.filter((a) => a.tick === tick)) await plugin.afterCommit!(action, CONTEXT);
      await plugin.afterTick!(tick, CONTEXT);
    }
    await plugin.onWorldStop!(CONTEXT, []);
    return { actions, report: getReport()! };
  }

  it("takes the actions out of the report and changes nothing else", async () => {
    const log = new FileActionLog(join(folder, "run", "actions.jsonl"));
    const { report, actions } = await reportOf({ actionLog: log });
    const { report: inMemory } = await reportOf();
    const saved: AgentAction[] = [];
    for await (const action of log.read()) saved.push(action);
    expect(saved).toEqual(actions);
    expect(report.rawActions).toEqual([]);
    expect(inMemory.rawActions).toHaveLength(actions.length);
    for (const part of ["metrics", "agents", "dialogue", "archetypes", "network"] as const) {
      expect(report[part], part).toEqual(inMemory[part]);
    }
    expect(report.summary.totalActions).toBe(actions.length);
    expect((await stat(join(folder, "run", "actions.jsonl"))).mode & 0o777).toBe(0o600);
  });

  it("does not add a run to the file of another", async () => {
    const path = join(folder, "actions.jsonl");
    const [action] = reportFixture().actions;
    const first = new FileActionLog(path);
    await first.append([action!]);
    await expect(new FileActionLog(path).append([action!])).rejects.toThrow("EEXIST");
  });

  it("writes the actions at the next tick when a write fails", async () => {
    const saved: AgentAction[] = [];
    let calls = 0;
    const actionLog = {
      append: async (actions: readonly AgentAction[]) => {
        if (++calls === 1) throw new Error("disk full");
        saved.push(...actions);
      },
      async *read() { yield* saved; },
    };
    const { actions, agentIds } = reportFixture({ agents: 3, ticks: 2 });
    const { plugin } = generatorFor(agentIds, { actionLog });
    await plugin.afterCommit!(actions[0]!, CONTEXT);
    await expect(plugin.afterTick!(1, CONTEXT)).rejects.toThrow("disk full");
    await plugin.afterCommit!(actions[1]!, CONTEXT);
    await plugin.afterTick!(2, CONTEXT);
    expect(saved).toEqual(actions.slice(0, 2));
  });
});
