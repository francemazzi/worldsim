import { describe, expect, it } from "vitest";
import { parseAgentAction } from "../../src/agents/internal/ActionParser.js";

describe("parseAgentAction", () => {
  it("keeps content, target, language, metadata and state update", () => {
    const parsed = parseAgentAction(`Here is my answer:
{
  "actionType": "speak", // I talk
  "content": "See {this} and http://a.test",
  "target": "Bruno",
  "language": "it",
  "metadata": { "topicId": "t1", "intensity": 3 },
  "stateUpdate": { "mood": "calm", "energy": 70 }
}
Hope it helps {}`);

    expect(parsed).toEqual({
      valid: true,
      actionType: "speak",
      payload: "See {this} and http://a.test",
      metadata: { target: "Bruno", language: "it", topicId: "t1", intensity: 1 },
      stateUpdate: { mood: "calm", energy: 70 },
    });
  });

  it.each([
    ["empty response", undefined],
    ["empty response", "   "],
    ["no JSON object in the response", "I am thinking about the vault code"],
    ["truncated JSON object", '{"actionType":"speak","content":"the vault co'],
    ["truncated JSON object", '{"actionType":"speak","content":"hi","stateUpdate":{"mood":"calm"}'],
    ["malformed JSON object", "{actionType: speak}"],
    ["actionType", '{"content":"hi"}'],
    ["actionType", '{"actionType":"teleport","content":"hi"}'],
    ['"speak" needs a non-empty text', '{"actionType":"speak"}'],
    ['"speak" needs a non-empty text', '{"actionType":"speak","content":{"text":"hi"}}'],
    ['"interact" needs a description', '{"actionType":"interact","content":" "}'],
  ])("refuses: %s", (reason, raw) => {
    expect(parseAgentAction(raw)).toEqual({ valid: false, reason: expect.stringContaining(reason) });
  });

  it("does not need content for silent actions", () => {
    expect(parseAgentAction('{"actionType":"observe"}')).toEqual({
      valid: true,
      actionType: "observe",
      payload: "",
    });
  });

  it("ignores fields of the wrong type without refusing the action", () => {
    expect(
      parseAgentAction(
        '{"actionType":"finish","language":"italiano","stateUpdate":{"goals":"rest","mood":"calm"}}',
      ),
    ).toEqual({ valid: true, actionType: "finish", payload: "", stateUpdate: { mood: "calm" } });
  });
});
