import { describe, expect, it } from "vitest";
import { formatOfflineDemo, simulateOfflineDemo } from "../../src/cli/offlineDemo.js";
import { compileScenarioFile } from "../../src/scenario/compileScenario.js";
import type { ScenarioPlan } from "../../src/types/ScenarioTypes.js";

const plan = () => compileScenarioFile("examples/village-well/scenario.json");

function without(scenario: ScenarioPlan, id: string): ScenarioPlan {
  return { ...scenario, agents: scenario.agents.filter((agent) => agent.id !== id) };
}

describe("the offline demo", () => {
  it("names who received the notice, who was told and whose decision changed", async () => {
    const result = await simulateOfflineDemo(plan());
    expect(result.recipients).toEqual(["Anna", "Bruno"]);
    expect(result.rows.map(({ name, toldBy, before, after }) => [name, toldBy, before, after])).toEqual([
      ["Anna", "the notice", "200 litres", "50 litres"],
      ["Bruno", "the notice", "200 litres", "50 litres"],
      ["Carla", "Bruno", "200 litres", "50 litres"],
      ["Dario", undefined, "200 litres", "200 litres"],
    ]);
    const text = formatOfflineDemo(result);
    expect(text).toContain("Heard by: Anna, Bruno");
    expect(text).toContain("Changed their decision: Anna, Bruno, Carla");
  });

  it("depends on the world, not on the script: without Bruno, Carla never hears of it", async () => {
    const { rows } = await simulateOfflineDemo(without(plan(), "bruno"));
    expect(rows.find(({ name }) => name === "Carla")).toMatchObject({ toldBy: undefined, after: "200 litres" });
  });

  it("gives the same result every time", async () => {
    expect(await simulateOfflineDemo(plan())).toEqual(await simulateOfflineDemo(plan()));
  });
});
