import { describe, it, expect } from "vitest";
import {
  buildProfilePrompt,
  buildStatePrompt,
  buildMemoryPrompt,
  buildRelationshipPrompt,
  buildPerceptsPrompt,
} from "../../src/agents/ProfilePromptBuilder.js";
import { promptsFor } from "../../src/prompts/index.js";
import { AttentionPolicy } from "../../src/perception/AttentionPolicy.js";
import type { Stimulus } from "../../src/types/StimulusTypes.js";
import type { AgentProfile, AgentInternalState } from "../../src/types/AgentTypes.js";
import type { MemoryEntry } from "../../src/types/MemoryTypes.js";
import type { Relationship } from "../../src/types/GraphTypes.js";

const en = promptsFor("en");

describe("ProfilePromptBuilder", () => {
  describe("buildProfilePrompt", () => {
    it("renders all profile fields", () => {
      const profile: AgentProfile = {
        name: "Dr. Marco Rossi",
        age: 45,
        profession: "Medico",
        personality: ["empatico", "metodico"],
        goals: ["curare i pazienti"],
        backstory: "20 anni di esperienza",
        skills: ["diagnosi", "chirurgia"],
      };
      const result = buildProfilePrompt(profile, en);
      expect(result).toContain("--- IDENTITY ---");
      expect(result).toContain("Name: Dr. Marco Rossi");
      expect(result).toContain("Age: 45");
      expect(result).toContain("Profession: Medico");
      expect(result).toContain("empatico, metodico");
      expect(result).toContain("curare i pazienti");
      expect(result).toContain("20 anni di esperienza");
      expect(result).toContain("diagnosi, chirurgia");
    });

    it("omits optional fields when not provided", () => {
      const profile: AgentProfile = {
        name: "Alice",
        personality: ["curiosa"],
        goals: ["esplorare"],
      };
      const result = buildProfilePrompt(profile, en);
      expect(result).toContain("Name: Alice");
      expect(result).not.toContain("Age:");
      expect(result).not.toContain("Profession:");
      expect(result).not.toContain("Backstory:");
      expect(result).not.toContain("Skills:");
    });

    it("renders customFields", () => {
      const profile: AgentProfile = {
        name: "Test",
        personality: ["calma"],
        goals: ["testare"],
        customFields: { hobby: "lettura", livello: 5 },
      };
      const result = buildProfilePrompt(profile, en);
      expect(result).toContain("hobby: lettura");
      expect(result).toContain("livello: 5");
    });
  });

  describe("buildStatePrompt", () => {
    it("renders state fields", () => {
      const state: AgentInternalState = {
        mood: "felice",
        energy: 80,
        goals: ["completare il progetto"],
        beliefs: { mondo: "pacifico" },
        knowledge: { fatto1: "la terra è rotonda" },
        custom: {},
      };
      const result = buildStatePrompt(state, en);
      expect(result).toContain("--- INTERNAL STATE ---");
      expect(result).toContain("Mood: felice");
      expect(result).toContain("Energy: 80/100");
      expect(result).toContain("completare il progetto");
      expect(result).toContain("mondo: pacifico");
      expect(result).toContain("fatto1: la terra è rotonda");
    });

    it("omits empty beliefs and knowledge", () => {
      const state: AgentInternalState = {
        mood: "neutro",
        energy: 50,
        goals: [],
        beliefs: {},
        knowledge: {},
        custom: {},
      };
      const result = buildStatePrompt(state, en);
      expect(result).not.toContain("Beliefs:");
      expect(result).not.toContain("Knowledge:");
    });
  });

  describe("buildMemoryPrompt", () => {
    it("returns empty string for no memories", () => {
      expect(buildMemoryPrompt([], en)).toBe("");
    });

    it("formats memories with tick and type", () => {
      const memories: MemoryEntry[] = [
        {
          id: "1",
          agentId: "a",
          tick: 3,
          type: "action",
          content: "spoke to Alice",
          timestamp: new Date(),
        },
        {
          id: "2",
          agentId: "a",
          tick: 5,
          type: "observation",
          content: "Bob left the room",
          timestamp: new Date(),
        },
      ];
      const result = buildMemoryPrompt(memories, en);
      expect(result).toContain("--- RECENT MEMORY ---");
      expect(result).toContain("[tick 3, action] spoke to Alice");
      expect(result).toContain("[tick 5, observation] Bob left the room");
    });
  });

  describe("buildRelationshipPrompt", () => {
    it("returns empty string for no relationships", () => {
      expect(buildRelationshipPrompt([], en)).toBe("");
    });

    it("formats relationships", () => {
      const rels: Relationship[] = [
        {
          from: "agent-1",
          to: "alice",
          type: "trusts",
          strength: 0.9,
          since: 1,
          lastInteraction: 10,
        },
        {
          from: "agent-1",
          to: "bob",
          type: "knows",
          strength: 0.3,
          since: 5,
        },
      ];
      const result = buildRelationshipPrompt(rels, en);
      expect(result).toContain("--- RELATIONSHIPS ---");
      expect(result).toContain("alice: type=trusts, strength=0.9, since tick 1, last interaction tick 10");
      expect(result).toContain("bob: type=knows, strength=0.3, since tick 5");
      expect(result).not.toContain("bob: type=knows, strength=0.3, since tick 5, last");
    });
  });

  describe("buildPerceptsPrompt", () => {
    it.each([
      [0.0005, "50cm"],
      [0.001, "1m"],
      [0.02, "20m"],
      [1.25, "1.3km"],
    ])("writes %f km as %s", (distanceKm, text) => {
      const stimulus: Stimulus = {
        id: "s1", kind: "speech", channel: "sound", source: { kind: "agent", id: "ada" },
        tick: 1, intensity: 1, payload: { text: "ciao" },
      };
      const percept = { stimulus, via: "sound" as const, distanceKm, perceivedIntensity: 1, tick: 1 };
      const [ranked] = new AttentionPolicy().rank([percept], {
        agentId: "bob", currentTick: 1,
        agentState: { mood: "calm", energy: 100, goals: [], beliefs: {}, knowledge: {}, custom: {} },
      });
      expect(buildPerceptsPrompt([ranked!], en, undefined)).toContain(`about ${text} away`);
    });
  });
});
