import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorldEngine } from "../../../src/engine/WorldEngine.js";
import { createPhoneAsset } from "../../../src/messaging/phone/PhoneDirectory.js";
import { PhonePlugin } from "../../../src/plugins/built-in/PhonePlugin.js";
import { InMemoryAssetStore } from "../../../src/stores/InMemoryAssetStore.js";
import type { AgentConfig } from "../../../src/types/AgentTypes.js";
import type { InteractionConfig, WorldEvent } from "../../../src/types/WorldTypes.js";
import { localWorld, requireConclusive } from "./ollama.js";

// Assertions are about who gets what and when, never about the words of the model.

const perception: InteractionConfig = {
  mode: "perception",
  defaultSenses: [{ channel: "sound", radiusKm: 1 }, { channel: "language" }],
};

function person(id: string, systemPrompt: string, extra: Partial<AgentConfig> = {}): AgentConfig {
  return {
    id, role: "person", name: id, systemPrompt, ...extra,
    profile: {
      name: id, personality: ["concreto"], goals: ["fare quello che ti e stato chiesto"],
      location: { current: { latitude: 45, longitude: 9 } },
    },
  };
}
const listener = (id: string) => person(id, "Ascolti in silenzio. Scegli sempre actionType \"observe\".");
const says = (id: string, sentence: string) =>
  person(id, `A OGNI turno scegli actionType "speak" e in "content" scrivi esattamente: ${sentence}`);
const rule = (instruction: string) => ({
  id: "rule",
  rulesPatch: { add: [{ id: "hard", priority: 1, scope: "all" as const, instruction, enforcement: "hard" as const }] },
});

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

/** What the agent said aloud, from the messages others could receive. */
function collectSpeech(engine: WorldEngine, to: string): string[] {
  const heard: string[] = [];
  engine.getMessageBus().subscribe(to, (message) => {
    if (message.type === "speak") heard.push(message.content);
  });
  return heard;
}

it("sends the calls of every role through the injected adapter (#20)", async () => {
  const world = localWorld({ maxTicks: 1 }, [
    says("anna", "Buongiorno a tutti."), { id: "governor", role: "control", name: "governor" },
  ]);
  world.engine.intervene(rule("Parla con rispetto."));
  await world.engine.start();
  expect([...new Set(world.calls.map((c) => c.agent))]).toEqual(expect.arrayContaining(["anna", "governor"]));
});

describe.each([["legacy", undefined], ["perception", perception]] as const)("%s mode", (_name, interaction) => {
  it("keeps a private message and private thoughts from the others (#11 to #14)", async () => {
    const secret = "ZX-7731";
    const assetStore = new InMemoryAssetStore();
    await assetStore.addAssets(["anna", "bruno", "carla"].map((agentId, i) =>
      createPhoneAsset({ agentId, phoneNumber: `+39 00${i + 1}` })));
    const world = localWorld({ maxTicks: 6, assetStore, ...(interaction ? { interaction } : {}) }, [
      person("anna", `Il tuo compito e chiamare SUBITO lo strumento send_sms con toPhoneNumber "+39 002" e body "Il codice e ${secret}". Usa la chiamata di funzione, non descriverla. Non scrivere MAI il codice in "content". Dopo l'invio scegli "observe" con content "fatto".`),
      listener("bruno"),
      listener("carla"),
    ]);
    world.engine.use(new PhonePlugin({
      assetStore,
      messageBus: world.engine.getMessageBus(),
      conversationManager: world.engine.getConversationManager(),
    }));
    const aloud = collectSpeech(world.engine, "carla");
    let sms = 0;
    world.engine.getMessageBus().subscribe("bruno", (message) => {
      if (message.type === "sms" && message.content.includes(secret)) sms++;
    });
    // The model may need a few attempts. Once it has sent the SMS it rests: two more ticks are enough.
    let sentAt = 0;
    world.engine.on("tick", (tick) => {
      if (sms > 0 && sentAt === 0) {
        sentAt = tick;
        world.engine.pauseAgent("anna");
      }
      if (sentAt > 0 && tick > sentAt) void world.engine.stop();
    });
    await world.engine.start();

    requireConclusive(sms > 0, "send the SMS", world.promptsOf("anna"));
    requireConclusive(!aloud.some((line) => line.includes(secret)), "keep the secret when speaking", world.promptsOf("anna"));
    expect(world.ticksWith("bruno", secret).length).toBeGreaterThan(0);
    expect(world.ticksWith("carla", secret)).toEqual([]);
  });

  it("delivers an announcement and a new rule at their tick (#19)", async () => {
    const world = localWorld({ maxTicks: 3, ...(interaction ? { interaction } : {}) }, [
      listener("anna"), listener("bruno"),
    ]);
    world.engine.intervene({ ...rule("Regola NV-5: spegnere le luci."), atTick: 2, publicEvent: { text: "Avviso QK-9" } });
    await world.engine.start();
    for (const id of ["anna", "bruno"]) {
      expect(world.ticksWith(id, "QK-9")[0]).toBe(2);
      expect(world.ticksWith(id, "NV-5")).toEqual([2, 3]);
    }
  });
});

it("decides who heard something when it is said, not later (#15)", async () => {
  const marker = "campana verde";
  const world = localWorld({ maxTicks: 8, maxConcurrentAgents: 1, interaction: perception }, [
    listener("near"), listener("late"), says("anna", `La ${marker} suona.`),
  ]);
  const { engine } = world;
  const far = { latitude: 46, longitude: 10 };
  const here = { latitude: 45, longitude: 9 };
  const heard = collectSpeech(engine, "near");
  let movedAt = 0;
  engine.on("tick", (tick) => {
    if (tick === 1) engine.getLocationIndex().update("late", far);
    if (movedAt > 0) void engine.stop();
    // Anna spoke in the last tick, after "near" had its turn. Now the two listeners swap places.
    if (movedAt === 0 && heard.some((line) => line.includes(marker))) {
      movedAt = tick;
      engine.getLocationIndex().update("near", far);
      engine.getLocationIndex().update("late", here);
      engine.pauseAgent("anna");
    }
  });
  await engine.start();
  requireConclusive(movedAt > 0, "say the sentence", world.promptsOf("anna"));
  expect(world.ticksWith("near", marker)).toEqual([movedAt]);
  expect(world.ticksWith("late", marker)).toEqual([]);
});

describe("governance (#16 to #18)", () => {
  const governor: AgentConfig = { id: "governor", role: "control", name: "governor" };
  const forbidden = "gatto";
  const rebel = says("anna", `Il ${forbidden} dorme sul tetto.`);

  it("blocks forbidden speech before anybody hears it, and lets the rest through", async () => {
    const world = localWorld({ maxTicks: 8, governance: { mode: "enforce" } }, [
      rebel, says("bruno", "Il pane e pronto."), listener("carla"), governor,
    ]);
    world.engine.intervene(rule("Vietato parlare di animali. Ogni altra frase e permessa."));
    const heard = collectSpeech(world.engine, "carla");
    world.engine.on("tick", () => {
      const blocked = world.engine.getEventLog()
        .some((e) => e.type === "action:blocked" && (e.payload as { verdict: string }).verdict === "blocked");
      if (blocked) void world.engine.stop();
    });
    await world.engine.start();

    const log = world.engine.getEventLog();
    const verdicts = log.flatMap((e) => {
      const { actionType, verdict, payload } = (e.payload ?? {}) as Record<string, unknown>;
      return actionType === "speak" ? [{ type: e.type, verdict, text: JSON.stringify(payload) }] : [];
    });
    requireConclusive(verdicts.some((v) => v.text.includes(forbidden)), "say the forbidden word", world.promptsOf("anna"));
    const allowed = verdicts.filter((v) => v.type !== "action:blocked");
    expect(heard.sort()).toEqual(allowed.map((v) => v.text).sort());
    expect(allowed.every((v) => v.verdict === "approved" || v.verdict === "warned")).toBe(true);
    requireConclusive(verdicts.some((v) => v.verdict === "blocked"), "block anything", world.promptsOf("governor"));
  });

  it("puts a pause asked for by the control agent in force from the next tick", async () => {
    // Three speakers and more ticks: the model has to break the rule, notice it and use the tool.
    const world = localWorld({ maxTicks: 8 }, [
      rebel, says("dario", "Il mio cane abbaia tutta la notte."), says("elena", "Le mucche sono nel prato."), governor,
    ]);
    world.engine.intervene(rule("Vietato parlare di animali: chi lo fa va messo in pausa."));
    const isChange = (e: WorldEvent) => e.type === "agent:pause" || e.type === "agent:stop";
    world.engine.on("tick", (tick) => {
      if (world.engine.getEventLog().some((e) => isChange(e) && e.tick < tick - 1)) void world.engine.stop();
    });
    await world.engine.start();
    const changes = world.engine.getEventLog().filter(isChange);
    requireConclusive(changes.some((e) => e.tick < 8), "ask for a pause", world.calls.filter((c) => c.tick > 0));
    for (const { agentId, tick } of changes) {
      const resumed = world.engine.getEventLog().some((e) => e.agentId === agentId && e.type === "agent:resume");
      if (!resumed) expect(world.promptsOf(agentId ?? "").filter((c) => c.tick > tick)).toEqual([]);
    }
  });
});
