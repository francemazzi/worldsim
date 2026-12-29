import { describe, expect, it } from "vitest";
import { formatOfflineDemo, OFFICE, simulateOfflineDemo, VILLAGE, type OfflineScript } from "../../src/cli/offlineDemo.js";
import { compileScenarioFile } from "../../src/scenario/compileScenario.js";
import type { ScenarioPlan } from "../../src/types/ScenarioTypes.js";

const plan = ({ scenario }: OfflineScript) => compileScenarioFile(`examples/${scenario}/scenario.json`);

function without(scenario: ScenarioPlan, id: string): ScenarioPlan {
  return { ...scenario, agents: scenario.agents.filter((agent) => agent.id !== id) };
}

describe.each([
  { demo: "office", script: OFFICE, people: ["Nina", "Omar", "Lea", "Paul"] },
  { demo: "village", script: VILLAGE, people: ["Anna", "Bruno", "Carla", "Dario"] },
])("the offline demo of the $demo", ({ script, people }) => {
  const [first, teller, told, away] = people as [string, string, string, string];
  const { before, after } = script;

  it("names who heard the news, who was told and whose decision changed", async () => {
    const result = await simulateOfflineDemo(plan(script), script);
    expect(result.recipients).toEqual([first, teller]);
    expect(result.rows.map((row) => [row.name, row.toldBy, row.before, row.after])).toEqual([
      [first, "the announcement", before, after],
      [teller, "the announcement", before, after],
      [told, teller, before, after],
      [away, undefined, before, before],
    ]);
    const text = formatOfflineDemo(result);
    expect(text).toContain(`Heard by: ${first}, ${teller}`);
    expect(text).toContain(`Changed their decision: ${first}, ${teller}, ${told}`);
  });

  it("depends on the world, not on the script: without the one who tells, the news stops", async () => {
    const { rows } = await simulateOfflineDemo(without(plan(script), script.teller), script);
    expect(rows.find(({ name }) => name === told)).toMatchObject({ toldBy: undefined, after: before });
  });

  it("gives the same result every time", async () => {
    expect(await simulateOfflineDemo(plan(script), script)).toEqual(await simulateOfflineDemo(plan(script), script));
  });
});
