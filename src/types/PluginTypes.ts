import type { Locale } from "./LocaleTypes.js";
import type { ToolEffect } from "./ToolTypes.js";
import type { WorldContext, WorldEvent } from "./WorldTypes.js";
import type {
  AgentAction,
  AgentState,
  AgentStatus,
  AgentControlEvent,
} from "./AgentTypes.js";
import type { ActionRejection, CheckObjection } from "./GovernanceTypes.js";
import type { RulesContext } from "./RulesTypes.js";
import type { InterventionRecord } from "./InterventionTypes.js";
import type { CrossWorldEnvelope } from "../federation/types.js";
import type { Stimulus } from "./StimulusTypes.js";
import type { Percept } from "./PerceptionTypes.js";
import type { NeedsState } from "./NeedsTypes.js";
import type { Message, MessageDeliveryReceipt } from "../messaging/Message.js";

export type CrossWorldMessageDirection = "inbound" | "outbound";

/** What an agent has in front of it when it decides. */
export interface TurnInput {
  /** Without the speech that `percepts` already contains. */
  readonly messages: readonly Message[];
  /** Empty without the perception layer. */
  readonly percepts: readonly Percept[];
}

export interface WorldSimPlugin {
  name: string;
  version: string;
  /** If true, hooks on this plugin can run in parallel with other parallel plugins. Default false. */
  parallel?: boolean | undefined;
  onBootstrap?: ((ctx: WorldContext, rules: RulesContext) => Promise<void>) | undefined;
  onWorldTick?: ((tick: number, ctx: WorldContext) => Promise<void>) | undefined;
  /**
   * Changes an action before it is recorded. In `enforce` mode only allowed actions get here. To
   * react to an action use `afterCommit`.
   */
  onAgentAction?: ((
    action: AgentAction,
    state: AgentState,
  ) => Promise<AgentAction>) | undefined;
  /**
   * Only in `enforce` mode, and in place of `onAgentAction` for this plugin: changes a proposed
   * action before it is judged. Nothing has happened yet, so it must have no effects of its own. A
   * tool call has the payload `{ toolName, input }`; changing its type stops the tool. If the hook
   * throws, the action is rejected.
   */
  onActionProposed?: ((
    action: AgentAction,
    state: AgentState,
  ) => Promise<AgentAction>) | undefined;
  /**
   * Only in `enforce` mode, after every `onActionProposed` and before a control agent is asked: an
   * objection to the action, if any. It sees a copy it cannot change. If it throws, the action is
   * rejected.
   */
  validate?: ((action: AgentAction, ctx: WorldContext) => Promise<CheckObjection | undefined>) | undefined;
  /**
   * Once for each action that took effect, with a copy it cannot change. This is where a plugin
   * reacts: it changes resources or needs, counts, sends. In `observe` mode every action takes
   * effect, whatever its verdict.
   */
  afterCommit?: ((action: AgentAction, ctx: WorldContext) => Promise<void>) | undefined;
  /** Only in `enforce` mode: once for each rejected action, in place of `afterCommit`. */
  onRejected?: ((
    action: AgentAction,
    rejection: ActionRejection,
    ctx: WorldContext,
  ) => Promise<void>) | undefined;
  /**
   * Batch hook: called once with all actions from the tick.
   * If implemented, `onAgentAction` is NOT called for this plugin.
   * More efficient for plugins that process multiple actions (logging, analytics).
   */
  onAgentActionsBatch?: ((
    actions: AgentAction[],
    ctx: WorldContext,
  ) => Promise<void>) | undefined;
  /**
   * Once per tick, when everything that happened in it has taken effect: actions, needs,
   * relationships and the decisions of control agents. This is where a plugin measures the world.
   */
  afterTick?: ((tick: number, ctx: WorldContext) => Promise<void>) | undefined;
  /** Runs after the rules are loaded, and again when an intervention changes them. */
  onRulesLoaded?: ((rules: RulesContext) => Promise<void>) | undefined;
  /** Runs after an intervention has taken effect, before the agents of that tick. */
  onInterventionApplied?: ((
    record: InterventionRecord,
    ctx: WorldContext,
  ) => Promise<void>) | undefined;
  onWorldStop?: ((ctx: WorldContext, events: WorldEvent[]) => Promise<void>) | undefined;
  onAgentStatusChange?: ((
    event: AgentControlEvent,
    oldStatus: AgentStatus,
    newStatus: AgentStatus,
  ) => Promise<void>) | undefined;
  /**
   * Observes the final routing outcome after a message has been delivered or
   * deliberately dropped. The receipt is informational and cannot mutate or
   * duplicate delivery.
   */
  onMessageRouted?: ((
    receipt: MessageDeliveryReceipt,
    ctx: WorldContext,
  ) => Promise<void>) | undefined;
  /**
   * Fires before an agent decides, with exactly what it is about to be told: the messages it reads
   * and the percepts that reached its attention. The same ones can come again at the next iteration
   * of the turn, or later when the turn could not take place.
   */
  onTurnInput?: ((
    agentId: string,
    input: TurnInput,
    ctx: WorldContext,
  ) => Promise<void>) | undefined;
  /**
   * Fires for every cross-world envelope the local FederationBus handles.
   * `direction` is `"outbound"` when the envelope is leaving the local world
   * and `"inbound"` when it has just been received and validated.
   */
  onCrossWorldMessage?: ((
    envelope: CrossWorldEnvelope,
    direction: CrossWorldMessageDirection,
  ) => Promise<void>) | undefined;
  /**
   * Realistic Simulation hook (Phase 1+).
   *
   * Fires whenever a stimulus is published on the StimulusBus. Plugins may
   * inspect or transform the stimulus before it reaches the perception
   * engine. Returning `null` cancels the emission.
   */
  onStimulusEmit?: ((
    stimulus: Stimulus,
    ctx: WorldContext,
  ) => Promise<Stimulus | null>) | undefined;
  /**
   * Realistic Simulation hook (Phase 1+).
   *
   * Fires once for each stimulus an agent receives, with that percept alone
   * in the array. What it returns is what the agent gets: an empty array
   * means it never received the stimulus. Use it to change or drop a percept
   * on its own merits (e.g. occlusion, language modulation). To compare
   * percepts with each other use `onPerceptsGathered`.
   */
  onPerceptDelivered?: ((
    agentId: string,
    percepts: Percept[],
    ctx: WorldContext,
  ) => Promise<Percept[]>) | undefined;
  /**
   * Fires at each turn of an agent, with everything it noticed since the
   * oldest retained tick, before attention scoring. It decides what reaches
   * the attention of this turn, not who received a stimulus.
   */
  onPerceptsGathered?: ((
    agentId: string,
    percepts: Percept[],
    ctx: WorldContext,
  ) => Promise<Percept[]>) | undefined;
  /**
   * Realistic Simulation hook (Phase 4).
   *
   * Fires once per tick per agent that has a `NeedsState`. Lets plugins
   * apply external effects (a meal reduces hunger, fatigue grows in heat).
   */
  onNeedsTick?: ((
    agentId: string,
    needs: NeedsState,
    ctx: WorldContext,
  ) => Promise<NeedsState>) | undefined;
  tools?: AgentTool[] | undefined;
  /**
   * The same tools, described in the language of the world (`WorldConfig.locale`). When a plugin has
   * it, it is used in place of `tools`. It is asked once for each agent.
   */
  toolsIn?: ((locale: Locale) => AgentTool[]) | undefined;
}

export interface AgentTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /**
   * What the tool does. A `read` runs without asking a control agent. An `external` call is recorded
   * and made once for the same agent, tick and input. The engine warns about tools without it.
   */
  effect?: ToolEffect | undefined;
  /**
   * The tool changes nothing, in the world or outside it. Implied by `effect: "read"`. Set it on an
   * `external` tool that only fetches data, so that it needs no approval and can be retried. Leave
   * it out when in doubt. MCP tools never have it.
   */
  readOnly?: boolean | undefined;
  /** For an `external` tool: how long to wait before the outcome counts as uncertain. Default: no limit. */
  timeoutMs?: number | undefined;
  /**
   * Why this call cannot work, for instance an unknown recipient or a missing resource. Called in
   * `enforce` mode before a control agent is asked. It must not change anything.
   */
  validate?(input: unknown, ctx: WorldContext): Promise<string | undefined>;
  execute(input: unknown, ctx: WorldContext): Promise<unknown>;
}
