import { afterEach, describe, expect, it, vi } from "vitest";
import { WorldEngine } from "../../src/engine/WorldEngine.js";
import { reportGeneratorPlugin } from "../../src/plugins/built-in/ReportGeneratorPlugin.js";
import type { AgentConfig } from "../../src/types/AgentTypes.js";
import type { GeoLocation } from "../../src/types/LocationTypes.js";
import type { InteractionConfig } from "../../src/types/WorldTypes.js";
import { promptRecorder } from "../helpers/promptRecorder.js";

const square: GeoLocation = { latitude: 45, longitude: 9, label: "square" };

function world(interaction: Partial<InteractionConfig> = {}) {
  const { prompts, adapterFactory } = promptRecorder();
  const engine = new WorldEngine({
    worldId: "w", maxTicks: 2, tickIntervalMs: 0,
    llm: { baseURL: "http://localhost", apiKey: "test", model: "test" },
    adapterFactory,
    interaction: { mode: "perception", defaultSenses: [{ channel: "sound", radiusKm: 0.05 }], ...interaction },
  });
  return { engine, prompts };
}

function person(id: string, current?: GeoLocation, extra: Partial<AgentConfig> = {}): AgentConfig {
  return {
    id, role: "person", name: id, alwaysThink: true,
    profile: { name: id, personality: ["calm"], goals: [], ...(current ? { location: { current } } : {}) },
    ...extra,
  };
}

describe("geometry in perception mode", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("refuses to start with requirePerception, naming the agents", async () => {
    const { engine } = world({ requirePerception: true });
    engine.addAgent(person("placed", square));
    engine.addAgent(person("lost"));
    engine.addAgent(person("broken", { latitude: Number.NaN, longitude: 9 }));
    engine.addAgent(person("beyond", { latitude: 91, longitude: 9 }));
    engine.addAgent(person("senseless", undefined, { senses: [] }));
    await expect(engine.start()).rejects.toThrow(
      /lost: missing profile\.location; broken: invalid coordinates NaN, 9; beyond: invalid coordinates 91, 9$/,
    );
  });

  it("warns about agents without a position, and reports what they missed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { engine } = world();
    const report = reportGeneratorPlugin({ engine });
    engine.use(report.plugin);
    engine.addAgent(person("placed", square));
    engine.addAgent(person("away", { latitude: 46, longitude: 9 }));
    engine.addAgent(person("lost"));
    engine.addEntity({
      id: "bell", kind: "object", position: square,
      emitters: [{ kind: "sound", channel: "sound", payload: { text: "ding" } }],
    });
    await engine.start();

    expect(warn.mock.calls.flat().filter((line) => String(line).includes("Without a position")))
      .toEqual([expect.stringContaining("nothing: lost.")]);
    expect(report.getReport()?.metrics.perception).toMatchObject({
      received: 2,
      dropsByReason: { no_location: 2, out_of_range: 2 },
      missingPositionDrops: 2,
    });
  });

  it("puts the position after a move in the prompt", async () => {
    const { engine, prompts } = world();
    engine.addAgent(person("ada", square));
    engine.use({
      name: "move-ada",
      version: "1.0.0",
      async onWorldTick(tick) {
        if (tick === 2) engine.updateAgentPosition("ada", 45.5, 9.5, "mill");
      },
    });
    await engine.start();

    const positions = prompts.map(({ text }) => /Posizione attuale: .*/.exec(text)?.[0]);
    expect(positions).toEqual([
      "Posizione attuale: 45, 9 (square)",
      "Posizione attuale: 45.5, 9.5 (mill)",
    ]);
  });
});
