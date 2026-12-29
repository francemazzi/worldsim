import type { WorldScope } from "../worldScope.js";
import type { RunReplay } from "../../journal/RunReplay.js";
import type { RunJournal } from "../../journal/RunJournal.js";
import { WorldClock } from "../WorldClock.js";
import { AgentRegistry } from "../../agents/AgentRegistry.js";
import { ControlAgent } from "../../agents/ControlAgent.js";
import { PersonAgent } from "../../agents/PersonAgent.js";
import { MessageBus } from "../../messaging/MessageBus.js";
import type { ControlChannel } from "../ControlChannel.js";
import { IntraTickTimeline } from "../IntraTickTimeline.js";
import { PluginRegistry } from "../../plugins/PluginRegistry.js";
import { LLMAdapterPool } from "../../llm/LLMAdapterPool.js";
import type { TurnStage } from "./TurnStage.js";
import { CircularBuffer } from "../CircularBuffer.js";
import { ActivityScheduler } from "../../scheduling/ActivityScheduler.js";
import { TokenBudgetTracker } from "../../scheduling/TokenBudgetTracker.js";
import { NeighborhoodManager } from "../../graph/NeighborhoodManager.js";
import { ConversationManager } from "../../messaging/ConversationManager.js";
import { LocationIndex } from "../../location/LocationIndex.js";
import { BrainMemory } from "../../memory/BrainMemory.js";
import type { McpClientManager } from "../../mcp/McpClientManager.js";
import { StimulusBus } from "../../perception/StimulusBus.js";
import { PerceptionEngine } from "../../perception/PerceptionEngine.js";
import { TopicTracker } from "../../perception/TopicTracker.js";
import { NeedsTracker } from "../../needs/NeedsTracker.js";
import { InMemoryEntityRegistry } from "../../entities/InMemoryEntityRegistry.js";
import { AffordanceResolver } from "../../entities/AffordanceResolver.js";
import type {
  WorldConfig,
  WorldContext,
  WorldStatus,
  WorldEvent,
} from "../../types/WorldTypes.js";
import type { AgentConfig } from "../../types/AgentTypes.js";
import type { RulesContext } from "../../types/RulesTypes.js";
import type { GovernanceMode } from "../../types/GovernanceTypes.js";
import type { FederationBus } from "../../federation/FederationBus.js";

export type TickHandler = (tick: number) => void;
export type EventHandler = (event: WorldEvent) => void;

export interface WorldEngineRuntime {
  status: WorldStatus;
  /** `onBootstrap` has been called, so `onWorldStop` has to be. */
  pluginsStarted: boolean;
  config: WorldConfig;
  runId: string;
  /** Where IDs, dates and draws come from. */
  scope: WorldScope;
  journal?: RunJournal | undefined;
  /** The recorded run that this one repeats. Set at the start. */
  replay?: RunReplay | undefined;
  /** What verdicts do. The one of the configuration, or the default, which depends on the agents. */
  governanceMode: GovernanceMode;
  context: WorldContext;
  agentRegistry: AgentRegistry;
  messageBus: MessageBus;
  /** Not reachable from the public API, from plugins or from tools. */
  controlChannel: ControlChannel;
  timeline: IntraTickTimeline;
  rulesContext: RulesContext | null;
  pluginRegistry: PluginRegistry;
  llmPool: LLMAdapterPool;
  clock: WorldClock;
  controlAgents: ControlAgent[];
  personAgents: PersonAgent[];
  eventLog: CircularBuffer<WorldEvent>;
  pendingAgentConfigs: AgentConfig[];
  tickHandlers: TickHandler[];
  eventHandlers: EventHandler[];
  /** Status hooks started by host commands, which are synchronous. A tick waits for them. */
  statusHooks: Promise<void>[];
  /** Work that must finish before the first tick. */
  startTasks: (() => Promise<void>)[];
  brainMemory?: BrainMemory | undefined;
  turnStage: TurnStage;
  activityScheduler: ActivityScheduler;
  tokenBudgetTracker: TokenBudgetTracker;
  neighborhoodManager: NeighborhoodManager;
  conversationManager: ConversationManager;
  locationIndex: LocationIndex;
  mcpClientManager: McpClientManager;
  federationBus?: FederationBus | undefined;
  /**
   * Realistic Simulation primitives. Always instantiated; only routes
   * traffic when `WorldConfig.interaction.mode === "perception"`.
   */
  stimulusBus: StimulusBus;
  perceptionEngine: PerceptionEngine;
  topicTracker: TopicTracker;
  needsTracker: NeedsTracker;
  entityRegistry: InMemoryEntityRegistry;
  affordanceResolver: AffordanceResolver;
  perceptionEnabled: boolean;
}
