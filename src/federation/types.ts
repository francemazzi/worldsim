/**
 * Public type surface for the multi-world federation.
 *
 * Phase 0 establishes the type vocabulary only. Concrete implementations
 * (transport, directory, travel map) are introduced in later phases.
 */

export type FederatedAgentId = `${string}:${string}`;

export type WorldCapability = "messaging" | "calls" | "travel";

export interface WorldNode {
  worldId: string;
  displayName: string;
  coordinates?: { lat: number; lng: number };
  capabilities: WorldCapability[];
  endpoint?: string;
}

export type CrossWorldChannel =
  | "sms"
  | "email"
  | "call_request"
  | "call_turn"
  | "system"
  /** Between the buses of worlds that resume together. No agent sends or reads it. */
  | "resume";

export interface CrossWorldEnvelope<T = unknown> {
  id: string;
  fromWorldId: string;
  toWorldId: string;
  fromAgentId: string;
  toAgentId: string | "*";
  channel: CrossWorldChannel;
  payload: T;
  sentAtTick: number;
  sentAtRealTime: string;
  correlationId?: string;
}

export type Unsubscribe = () => void | Promise<void>;

/**
 * Forward declarations of subsystems implemented in later phases.
 * Phase 1 implements `FederationTransport` (in `./FederationTransport.ts`);
 * Phase 2 the directory; Phase 4 the travel map.
 */

import type { FederationTransport } from "./FederationTransport.js";
export type { FederationTransport } from "./FederationTransport.js";

export interface FederatedAgentDirectoryEntry {
  federatedId: FederatedAgentId;
  worldId: string;
  agentId: string;
  displayName: string;
  tags: string[];
  publicProfile: Record<string, unknown>;
  status: "active" | "traveling" | "stopped";
  lastSeenAt: string;
}

export interface FederatedAgentDirectoryQuery {
  worldId?: string;
  tags?: string[];
  nameQuery?: string;
  limit?: number;
}

export interface FederatedAgentDirectory {
  registerAgent(entry: FederatedAgentDirectoryEntry): Promise<void>;
  unregisterAgent(federatedId: FederatedAgentId): Promise<void>;
  unregisterAgentsByWorld(worldId: string): Promise<void>;
  lookup(
    query: FederatedAgentDirectoryQuery,
  ): Promise<FederatedAgentDirectoryEntry[]>;
  getAgent(
    federatedId: FederatedAgentId,
  ): Promise<FederatedAgentDirectoryEntry | null>;
}

export type TravelMode = "car" | "train" | "plane" | "walk";

export interface TravelOption {
  kind: TravelMode;
  estimatedTicks: number;
  energyCost: number;
}

export interface TravelEdge {
  fromWorldId: string;
  toWorldId: string;
  modes: TravelOption[];
}

export interface TravelMap {
  addEdge(edge: TravelEdge): void;
  getModes(fromWorldId: string, toWorldId: string): TravelOption[];
}

/** Where connected worlds go on from. All of them need the same one: see `planFederationResume()`. */
export interface FederationBoundary {
  /** The run and the last tick of each world, by `worldId`. */
  worlds: Record<string, { runId: string; tick: number }>;
  /** Sent to this world up to there, and not received yet. */
  inTransit: CrossWorldEnvelope[];
  /** How long to wait for the other worlds before giving up. Default: 60,000. */
  waitMs?: number | undefined;
}

export interface FederationConfig {
  worldNode: WorldNode;
  transport: FederationTransport;
  /**
   * Ids of the worlds whose messages are accepted. Without it nothing gets in. The sender's id is
   * what the envelope claims: the transport must make sure that only trusted worlds can publish.
   */
  peers?: readonly string[] | undefined;
  /** Envelopes kept while waiting for the next tick; the rest is dropped. Default: 1000. */
  maxInboundQueue?: number | undefined;
  directory?: FederatedAgentDirectory;
  travelMap?: TravelMap;
}
