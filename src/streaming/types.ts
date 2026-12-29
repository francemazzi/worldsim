import type { AgentAction, AgentStatus, AgentControlEvent, AgentInternalState, AgentProfile } from "../types/AgentTypes.js";
import type { WorldEvent, WorldStatus } from "../types/WorldTypes.js";
import type { Message } from "../messaging/Message.js";
import type { GeoLocation } from "../types/LocationTypes.js";
import type { ChatSendPayload, ChatResponsePayload, ChatStreamChunk, ChatHistoryPayload } from "../types/ChatTypes.js";

// ─── Server → Client events ─────────────────────────────────────────

export interface ServerToClientEvents {
  /** Emitted at each world tick with summary info. */
  "world:tick": (data: TickEvent) => void;

  /** Studio only: everything a world logged in one frame, in place of one message for each event. */
  "world:update": (data: WorldUpdate) => void;

  /** Emitted when the world status changes (running, paused, stopped). `runId` comes from Studio. */
  "world:status": (data: { worldId?: string; runId?: string; status: WorldStatus }) => void;

  /** Emitted when any agent performs an action (speak, observe, interact, tool_call, finish). */
  "agent:action": (data: AgentActionEvent) => void;

  /** Emitted when an agent's lifecycle status changes. */
  "agent:status": (data: AgentStatusEvent) => void;

  /** Emitted when a message is sent on the message bus. */
  "agent:message": (data: MessageEvent) => void;

  /** Emitted when an agent's internal state changes. */
  "agent:state": (data: AgentStateEvent) => void;

  /** Full snapshot sent on connect or on request. */
  "world:snapshot": (data: WorldSnapshot) => void;

  /** Generic world event from the event log. */
  "world:event": (data: WorldEvent) => void;

  /** Emitted when an agent moves (via tool or external GPS push). */
  "agent:moved": (data: AgentMovedEvent) => void;

  /** Chat response from an agent (non-streaming). */
  "chat:response": (data: ChatResponsePayload) => void;

  /** Streaming chat: emitted for each text chunk. */
  "chat:stream:chunk": (data: ChatStreamChunk) => void;

  /** Streaming chat: emitted when the stream is complete. */
  "chat:stream:end": (data: ChatResponsePayload) => void;

  /** Chat session history. */
  "chat:history": (data: ChatHistoryPayload) => void;

  /** Error events. */
  "error": (data: { message: string }) => void;
}

// ─── Client → Server events ─────────────────────────────────────────

export interface ClientToServerEvents {
  /** Subscribe to a specific agent's events. Joins the agent's room. */
  "subscribe:agent": (agentId: string) => void;

  /** Unsubscribe from a specific agent's events. Leaves the agent's room. */
  "unsubscribe:agent": (agentId: string) => void;

  /** Request current world snapshot. Studio can hold several runs: `worldId` or `runId` says which. */
  "request:snapshot": (request?: { worldId?: string; runId?: string }) => void;

  /** Subscribe to a specific world room. */
  "subscribe:world": (worldId: string) => void;

  /** Unsubscribe from a specific world room. */
  "unsubscribe:world": (worldId: string) => void;

  /** Pause an agent. `worldId`, here and below, is for Studio. */
  "command:pause": (data: { agentId: string; reason?: string; worldId?: string }) => void;

  /** Resume an agent. */
  "command:resume": (data: { agentId: string; worldId?: string }) => void;

  /** Stop an agent. */
  "command:stop": (data: { agentId: string; reason?: string; worldId?: string }) => void;

  /** Pause the world. */
  "command:world:pause": () => void;

  /** Resume the world. */
  "command:world:resume": () => void;

  /** Stop the world. */
  "command:world:stop": () => void;

  /** Push a real-world GPS position for an agent. */
  "command:update-position": (data: { agentId: string; latitude: number; longitude: number; label?: string }) => void;

  /** Send a chat message to an agent. */
  "chat:send": (data: ChatSendPayload) => void;

  /** Request chat history for a session. */
  "chat:history": (data: { agentId: string; sessionId: string }) => void;
}

// ─── Event payloads ──────────────────────────────────────────────────

export interface TickEvent {
  worldId?: string;
  tick: number;
  activeAgents: number;
  totalAgents: number;
  timestamp: string;
}

/** `seq` counts the events of a run from 0, so a client can tell a gap or a repetition. */
export type NumberedEvent = WorldEvent & { seq: number };

export interface WorldUpdate {
  worldId: string;
  runId: string;
  status: WorldStatus;
  tick: number;
  activeAgents: number;
  totalAgents: number;
  /** Events the run has logged so far, these included. */
  eventCount: number;
  events: NumberedEvent[];
  /** The agents that were paused, resumed or stopped. */
  statuses: Record<string, AgentStatus>;
  timestamp: string;
}

export interface AgentActionEvent {
  worldId?: string;
  agentId: string;
  agentName: string;
  action: AgentAction;
  tick: number;
  timestamp: string;
}

export interface AgentStatusEvent {
  worldId?: string;
  agentId: string;
  agentName: string;
  oldStatus: AgentStatus;
  newStatus: AgentStatus;
  event: AgentControlEvent;
  timestamp: string;
}

export interface MessageEvent {
  worldId?: string;
  message: Message;
  timestamp: string;
}

export interface AgentStateEvent {
  worldId?: string;
  agentId: string;
  agentName: string;
  state: AgentInternalState;
  tick: number;
  timestamp: string;
}

export interface AgentSnapshot {
  id: string;
  name: string;
  role: "person" | "control";
  status: AgentStatus;
  profile?: AgentProfile | undefined;
  state: AgentInternalState;
}

export interface WorldSnapshot {
  worldId: string;
  status: WorldStatus;
  tick: number;
  agents: AgentSnapshot[];
  recentEvents: WorldEvent[];
  /** Studio only. Its `recentEvents` carry their `seq`. */
  runId?: string;
  /** Studio only: events the run has logged so far. */
  eventCount?: number;
  timestamp: string;
}

export interface AgentMovedEvent {
  worldId?: string;
  agentId: string;
  agentName: string;
  from: GeoLocation | null;
  to: GeoLocation;
  tick: number;
  source: "agent_tool" | "external_gps";
  timestamp: string;
}
