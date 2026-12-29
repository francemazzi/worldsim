import type { AgentRole } from "./AgentTypes.js";
import type { GovernanceMode } from "./GovernanceTypes.js";
import type { Locale } from "./LocaleTypes.js";

export interface JournalConfig {
  /** Each run writes a folder of its own here, named after its `runId`. */
  directory: string;
  /**
   * What goes into the files.
   * - `"full"`: prompts, answers, messages, tool results and states, as they are. They can hold personal data.
   * - `"none"`: who did what and when, without any of the texts and values. Each entry lists what it leaves out.
   *
   * Default: `"full"`, or `"none"` in a world with `privacy`.
   */
  content?: "full" | "none" | undefined;
}

/**
 * - `run:start`, `run:end`: the limits of the run. Without the second it was interrupted.
 * - `tick:start`, `tick:end`
 * - `rules`: the rules in force, at the start and after every change
 * - `model:call`: a request to a model and its answer or error, also when it comes from the cache
 * - `turn`: what an agent was about to read, by ID, before its requests to the model. `ignored` has what
 *   reached its senses and not its prompt, by reason. Its actions are numbered from `firstAction`
 * - `tool:definition`: what models are told about a tool, before its first use
 * - `tool:call`: a tool with its input and its result or error
 * - `mcp:tools`: the tools that an MCP server offered to an agent
 * - `embedding`: a text and its vector, as base64 of numbers of 4 bytes
 * - `arrival`: a message from another world, in the tick in which it came in
 * - `departure`: a message to another world. It leaves when the tick is over and written
 * - `intervention`: an intervention when it is applied, with its rules read from their files
 * - `world:order`: who changed the world first, each time that several agents were about to
 * - `message`: a message for one recipient, or `*`
 * - `stimulus`: something that could be perceived, and who perceived it. `missedBy` has those who could have and did not, by reason
 * - `event`: an entry of the event log: actions, verdicts, interventions, changes of status
 * - `agent:state`, `entity:state`: the parts that changed since the last entry of the same subject
 * - `relationships`: those that changed or ended during the tick
 */
export type JournalEntryType =
  | "run:start" | "run:end" | "tick:start" | "tick:end" | "rules" | "turn" | "model:call"
  | "tool:definition" | "tool:call" | "mcp:tools" | "embedding" | "arrival" | "departure" | "intervention" | "world:order"
  | "message" | "stimulus" | "event" | "agent:state" | "entity:state" | "relationships";

export interface JournalEntry {
  /** 1, 2, 3… without gaps: the order in which things happened. */
  seq: number;
  /** `tick/subject/type/n`. Unlike `seq` it does not depend on which agent was faster. */
  id: string;
  type: JournalEntryType;
  tick: number;
  /** The agent or entity it is about. */
  subject?: string | undefined;
  /** The clock of the computer. Nothing in the order depends on it. */
  at: string;
  /** What is recorded with any `content` setting. */
  facts: Record<string, unknown>;
  /** Texts and values. */
  content?: Record<string, unknown> | undefined;
  /** The parts of `content` that were left out. */
  omitted?: string[] | undefined;
}

export interface JournalManifest {
  /** Changes when files of an earlier format can no longer be read in the same way. */
  formatVersion: number;
  runId: string;
  worldId: string;
  /** Also the version of the built-in plugins. */
  engineVersion: string;
  nodeVersion: string;
  startedAt: string;
  /** The run that this one repeats, up to a tick. */
  replayOf?: { runId: string; untilTick: number } | undefined;
  content: "full" | "none";
  /** The language and the version of the built-in prompts. Absent in journals of versions before 2.0. */
  prompts?: { locale: Locale; version: string } | undefined;
  /** What verdicts did: see `WorldConfig.governance`. Absent in journals of versions before 2.0. */
  governanceMode?: GovernanceMode | undefined;
  /** The settings of the world. Credentials are removed, objects with code are replaced by their name. */
  config: Record<string, unknown>;
  /** With `content: "none"` only the ID, role and model of each agent. */
  agents: Array<{ id: string; role: AgentRole } & Record<string, unknown>>;
  plugins: Array<{ name: string; version: string }>;
  /** What this journal cannot tell. */
  notRecorded: string[];
}
