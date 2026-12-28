import type { Rule } from "./RulesTypes.js";

/**
 * What the journal knows about an action: what the agent had in front of it, what was decided and
 * what followed. Texts and values are undefined in a run recorded without them.
 */
export interface ActionExplanation {
  actionId: string;
  agentId: string;
  tick: number;
  actionType: string;
  payload?: unknown;
  /** Nobody could notice it but those it was addressed to: it is not speech in the open or a visible act. */
  private: boolean;
  outcome: {
    /** False if it was blocked before it took effect. */
    tookEffect: boolean;
    verdict?: string | undefined;
    reason?: string | undefined;
    suggestion?: string | undefined;
  };
  /** The stimulus it answers to. */
  respondsTo?: RespondsTo | undefined;
  /** What entered the prompt. */
  read: ReadItem[];
  /** What was there to be noticed since its last turn and did not enter the prompt. */
  missed: MissedItem[];
  /** The rules in force that apply to the agent. */
  rules: Array<Pick<Rule, "id"> & Partial<Rule>>;
  /** What came out of it. Empty if it was blocked. */
  effects: {
    messages: SentMessage[];
    /** For an action that uses tools: the calls of its turn. */
    tools: ToolUse[];
  };
  /** What was different at the end of the tick. It can also come from others who acted in it. */
  changedInTick: Array<{ kind: "agent" | "entity"; id: string; changes: string[]; values?: Record<string, unknown> | undefined }>;
  /** Of the whole turn, which can hold several actions. */
  cost: { models: string[]; requests: number; cached: number; inputTokens: number; outputTokens: number; durationMs: number };
}

export interface RespondsTo {
  stimulusId: string;
  /** False if the engine chose the strongest one, because the model did not say. */
  stated: boolean;
}

export interface ReadItem {
  id: string;
  kind: "message" | "stimulus";
  /** Agent, entity or world. */
  from: string;
  /** When it was said, or happened. */
  tick: number;
  /** The action it comes from, which can be explained too. */
  actionId?: string | undefined;
  type: string;
  private: boolean;
  content?: unknown;
}

export interface MissedItem extends Omit<ReadItem, "content" | "private"> {
  /**
   * - `attention`: it had room or interest for others
   * - `plugin`: a plugin took it away
   * - `too_far_or_no_sense`: it was not near enough to be considered, or the agent has no sense for it
   * - the others are those of the perception layer, such as `out_of_range`, `below_floor` or `filtered`
   */
  reason: string;
}

export interface SentMessage {
  messageId: string;
  to: string[];
  type: string;
  private: boolean;
  content?: unknown;
}

export interface ToolUse {
  tool: string;
  effect?: string | undefined;
  failed: boolean;
  input?: unknown;
  result?: unknown;
  error?: string | undefined;
}
