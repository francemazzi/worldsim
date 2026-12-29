import type { AgentProfile, AgentInternalState } from "../types/AgentTypes.js";
import type { MemoryEntry } from "../types/MemoryTypes.js";
import type { Relationship, RelationshipTypeDefinition } from "../types/GraphTypes.js";
import type { ConsolidatedKnowledge } from "../types/PersistenceTypes.js";
import type { GeoLocation, LocationConfig } from "../types/LocationTypes.js";
import type { Asset, Household, Venue } from "../types/AssetTypes.js";
import type { RankedPercept } from "../perception/AttentionPolicy.js";
import type { Topic } from "../perception/TopicTracker.js";
import type { NeedsState } from "../types/NeedsTypes.js";
import type { AvailableAffordance } from "../entities/AffordanceResolver.js";
import { getPhoneMetadata } from "../messaging/phone/PhoneDirectory.js";
import type { Prompts } from "../prompts/index.js";

const section = (title: string, lines: string[]): string => `--- ${title} ---\n${lines.join("\n")}`;

export function buildProfilePrompt(profile: AgentProfile, { profile: t }: Prompts): string {
  const lines: string[] = [];
  lines.push(`${t.name}: ${profile.name}`);
  if (profile.age != null) lines.push(`${t.age}: ${profile.age}`);
  if (profile.profession) lines.push(`${t.profession}: ${profile.profession}`);
  lines.push(`${t.personality}: ${profile.personality.join(", ")}`);
  lines.push(`${t.goals}: ${profile.goals.join("; ")}`);
  if (profile.backstory) lines.push(`${t.backstory}: ${profile.backstory}`);
  if (profile.skills?.length) {
    lines.push(`${t.skills}: ${profile.skills.join(", ")}`);
  }
  if (profile.customFields) {
    for (const [key, value] of Object.entries(profile.customFields)) {
      lines.push(`${key}: ${String(value)}`);
    }
  }
  if (profile.location) {
    const position = describeLocation(profile.location, t);
    if (position) lines.push(position);
  }
  return section(t.section, lines);
}

export function buildStatePrompt(state: AgentInternalState, { state: t }: Prompts): string {
  const lines: string[] = [];
  lines.push(`${t.mood}: ${state.mood}`);
  lines.push(`${t.energy}: ${state.energy}/100`);
  if (state.goals.length > 0) {
    lines.push(`${t.goals}: ${state.goals.join("; ")}`);
  }
  const list = (values: Record<string, unknown>): string =>
    Object.entries(values).map(([key, value]) => `  - ${key}: ${String(value)}`).join("\n");
  if (Object.keys(state.beliefs).length > 0) lines.push(`${t.beliefs}:\n${list(state.beliefs)}`);
  if (Object.keys(state.knowledge).length > 0) lines.push(`${t.knowledge}:\n${list(state.knowledge)}`);
  return section(t.section, lines);
}

export function buildMemoryPrompt(memories: MemoryEntry[], { memory: t }: Prompts): string {
  return memories.length === 0 ? "" : section(t.recent, memories.map(memoryLine));
}

export function buildSemanticMemoryPrompt(memories: MemoryEntry[], { memory: t }: Prompts): string {
  return memories.length === 0 ? "" : section(t.relevant, memories.map(memoryLine));
}

function memoryLine({ tick, type, content }: MemoryEntry): string {
  return `[tick ${tick}, ${type}] ${content}`;
}

export function buildRelationshipPrompt(
  relationships: Relationship[],
  { relationships: t }: Prompts,
  typeRegistry?: Map<string, RelationshipTypeDefinition>,
): string {
  if (relationships.length === 0) return "";
  return section(t.section, relationships.map((r) => {
    const meta = r.metadata as { status?: string; socialWitnesses?: string[] } | undefined;
    const typeDef = typeRegistry?.get(r.type);
    return t.line({
      to: r.to,
      type: typeDef ? `${typeDef.title} (${typeDef.description})` : r.type,
      strength: r.strength.toFixed(1),
      status: meta?.status === "proposed" ? t.proposed
        : meta?.status === "mutual" ? t.mutual
        : meta?.status === "validated" ? t.validated(meta.socialWitnesses ?? [])
        : meta?.status === "broken" ? t.broken
        : "",
      since: r.since,
      last: r.lastInteraction,
    });
  }));
}

export function buildKnowledgePrompt(knowledge: ConsolidatedKnowledge[], { memory: t }: Prompts): string {
  if (knowledge.length === 0) return "";
  return section(t.knowledge, knowledge.map((k) =>
    `[${k.category ?? t.generalCategory}, ${t.importance} ${k.importance.toFixed(1)}] ${k.summary}`));
}

function describeLocation({ home, current }: LocationConfig, t: Prompts["profile"]): string {
  const describe = (title: string, { latitude, longitude, label }: GeoLocation): string =>
    `${title}: ${latitude}, ${longitude}${label ? ` (${label})` : ""}`;
  const parts = [
    ...(home ? [describe(t.home, home)] : []),
    ...(current ? [describe(t.current, current)] : []),
  ];
  return parts.length === 0 ? "" : `${t.position}: ${parts.join(" | ")}`;
}

export function buildPersonalityEnforcement(profile: AgentProfile, { personality: t }: Prompts): string {
  return section(t.section, [
    t.opening,
    t.voice(profile.name),
    ...(profile.personality.length > 0 ? t.traits(profile.personality.join(", ")) : []),
    ...(profile.age != null ? [t.age(profile.age)] : []),
    ...(profile.profession ? [t.profession(profile.profession)] : []),
    ...t.closing,
  ]);
}

export function buildSocialDynamics(
  relationships: Relationship[],
  { social: t }: Prompts,
  typeRegistry?: Map<string, RelationshipTypeDefinition>,
): string {
  const lines: string[] = [];
  const titleOf = ({ type }: Relationship): string => typeRegistry?.get(type)?.title ?? type;
  const statusOf = ({ metadata }: Relationship): string | undefined =>
    (metadata as { status?: string } | undefined)?.status;

  if (relationships.length === 0) {
    lines.push(t.strangers);
  } else {
    lines.push(t.current);
    for (const r of relationships) {
      lines.push(`- ${r.to}: ${titleOf(r)}, ${t.trust(r.strength)} (${t.strength}: ${r.strength.toFixed(1)})`);
      if (r.strength < 0.3) lines.push(t.distrust(r.to));
    }

    const list = (title: string, statuses: string[], line: (r: Relationship) => string): void => {
      const some = relationships.filter((r) => statuses.includes(statusOf(r) ?? ""));
      if (some.length > 0) lines.push("", title, ...some.map(line));
    };
    list(t.significant, ["validated", "mutual"], (r) => t.significantLine({
      to: r.to, type: titleOf(r), validated: statusOf(r) === "validated", guide: t.guides[r.type],
    }));
    list(t.pending, ["proposed"], (r) => t.pendingLine(titleOf(r), r.to));
    list(t.broken, ["broken"], (r) => t.brokenLine(titleOf(r), r.to));
  }

  return section(t.section, [...lines, "", ...t.rules]);
}

export function buildAssetPrompt(
  assets: Asset[],
  { assets: t }: Prompts,
  household?: Household | undefined,
  currentVenue?: Venue | undefined,
): string {
  if (assets.length === 0 && !household && !currentVenue) return "";

  const sections: string[] = [];

  // Personal assets
  const personal = assets.filter((a) => a.ownerType === "agent");
  if (personal.length > 0) {
    sections.push(t.personal);
    for (const a of personal) {
      const parts = [a.name];
      if (a.type === "resource" && a.quantity != null) parts.push(`${a.quantity}%`);
      else if (a.quantity != null) parts.push(`${a.quantity}`);
      if (a.value != null) parts.push(t.money(a.value));
      if (a.condition != null) parts.push(t.condition(a.condition));
      if (a.description) parts.push(a.description);
      sections.push(`  - ${parts.join(", ")}`);
    }

    // Highlight communication & transportation affordances so the LLM knows
    // which tools are actually usable (send_sms, start_call, move_*).
    const phones = personal
      .map((a) => ({ asset: a, meta: getPhoneMetadata(a) }))
      .filter((x): x is { asset: Asset; meta: NonNullable<ReturnType<typeof getPhoneMetadata>> } => x.meta != null);
    if (phones.length > 0) {
      sections.push(t.phones);
      for (const { meta } of phones) {
        const parts = [`${t.number}: ${meta.phoneNumber}`];
        if (meta.online === false) parts.push("offline");
        if (meta.contacts?.length) {
          const contactList = meta.contacts
            .slice(0, 10)
            .map((c) => `${c.name}=${c.phoneNumber}`)
            .join(", ");
          parts.push(`${t.contacts}: ${contactList}${meta.contacts.length > 10 ? ", ..." : ""}`);
        }
        sections.push(`  - ${parts.join(" | ")}`);
      }
    }

    const vehicles = personal.filter((a) => a.type === "vehicle");
    if (vehicles.length > 0) {
      sections.push(t.vehicles);
      for (const v of vehicles) {
        const parts = [v.name];
        const mode = (v.metadata as { mode?: string } | undefined)?.mode;
        if (mode) parts.push(`${t.vehicleMode}: ${mode}`);
        if (v.condition != null) parts.push(t.condition(v.condition));
        sections.push(`  - ${parts.join(", ")}`);
      }
    }
  }

  // Household assets
  if (household) {
    const familyAssets = assets.filter((a) => a.ownerType === "household" && a.owner === household.id);
    sections.push(t.household(household.name, household.members.join(", ")));
    if (familyAssets.length > 0) {
      sections.push(t.householdAssets);
      for (const a of familyAssets) {
        const parts = [a.name];
        if (a.value != null) parts.push(t.money(a.value));
        sections.push(`  - ${parts.join(", ")}`);
      }
    }
  }

  // Community assets
  const community = assets.filter((a) => a.ownerType === "community");
  if (community.length > 0) {
    sections.push(t.community);
    for (const a of community) {
      const parts = [a.name];
      if (a.condition != null) parts.push(t.communityCondition(a.condition));
      sections.push(`  - ${parts.join(", ")}`);
    }
  }

  // Current venue
  if (currentVenue) {
    const visitors = currentVenue.currentVisitors ?? [];
    sections.push(`${t.venue}: ${currentVenue.name} (${currentVenue.venueType})`);
    if (visitors.length > 0) {
      sections.push(`  ${t.present}: ${visitors.join(", ")}`);
    } else {
      sections.push(`  ${t.emptyVenue}`);
    }
  }

  return section(t.section, sections);
}

export function buildConflictInstructions({ behaviour: t }: Prompts): string {
  return section(t.section, t.lines);
}

/**
 * Renders the percepts the perception layer surfaced this tick. Percepts
 * are listed in salience order so the LLM picks them up top-down. The
 * section is intentionally short — long lists hurt model attention more
 * than they help.
 */
export function buildPerceptsPrompt(
  percepts: RankedPercept[],
  { percepts: t }: Prompts,
  topicById: Map<string, Topic> | undefined,
): string {
  if (percepts.length === 0) return "";
  const lines: string[] = [];
  lines.push(t.opening);
  for (const r of percepts) {
    const stim = r.percept.stimulus;
    const text = describePerceptText(r, t);
    const lang = r.percept.intelligibility;
    const speaker = stim.source.kind === "agent"
      ? stim.source.id
      : `${stim.source.kind}:${stim.source.id}`;
    const distance = r.percept.distanceKm > 0
      ? t.distance(formatDistance(r.percept.distanceKm))
      : "";
    let topicLabel = "";
    if (stim.topicId && topicById) {
      const topic = topicById.get(stim.topicId);
      if (topic) {
        const label = topic.label ?? stim.topicId;
        topicLabel = t.topic(label);
      }
    }
    const line = { id: stim.id, kind: stim.kind, from: `${speaker}${distance}`, topic: topicLabel };
    if (stim.kind === "speech") {
      const understood = lang == null || lang >= 1
        ? text
        : lang === 0 ? t.unknownLanguage : t.halfUnderstood(text);
      lines.push(t.speech({ ...line, text: understood }));
    } else {
      lines.push((stim.kind === "action" ? t.action : t.other)({ ...line, text }));
    }
  }
  return section(t.section, [...lines, "", ...t.closing]);
}

/**
 * Renders a single open topic as conversational context. Used when an agent
 * is "in" a topic and we want to remind them of the thread. Pass only the
 * participants the agent has perceived.
 */
export function buildTopicContextPrompt(
  topic: Topic,
  { topic: t }: Prompts,
  perceivedParticipants: string[],
): string {
  return section(t.section, [
    t.active(topic.id, topic.label),
    ...(perceivedParticipants.length > 0 ? [`${t.participants}: ${perceivedParticipants.join(", ")}`] : []),
    t.since(topic.startTick, topic.lastTick),
  ]);
}

export function buildDynamicGoalsPrompt(goals: string[], { needs: t }: Prompts): string {
  if (goals.length === 0) return "";
  return section(t.goalsSection, [...goals.map((g) => `  - ${g}`), t.goalsNote]);
}

/**
 * Renders the agent's needs as an internal-state section. Only active
 * needs (above their `activationThreshold`) are surfaced; satisfied needs
 * stay silent.
 */
export function buildNeedsPrompt(needs: NeedsState | undefined, { needs: t }: Prompts): string {
  if (!needs || needs.needs.length === 0) return "";
  const active = needs.needs.filter((n) => n.value >= (n.activationThreshold ?? 0.5));
  if (active.length === 0) return "";
  const lines: string[] = [];
  for (const n of active) {
    const intensity = describeNeedIntensity(n.value, n.criticalThreshold ?? 0.9, t.intensity);
    lines.push(`  - ${n.label ?? n.id}: ${intensity} (${(n.value * 100).toFixed(0)}%)`);
  }
  return section(t.section, lines);
}

/**
 * Renders actions exposed by entities the agent currently perceives.
 */
export function buildAffordancesPrompt(
  affordances: AvailableAffordance[],
  { affordances: t }: Prompts,
): string {
  if (affordances.length === 0) return "";
  const lines: string[] = [];
  for (const item of affordances.slice(0, 12)) {
    const entityName = item.entity.name ?? item.entity.id;
    const description = item.affordance.description
      ? ` — ${item.affordance.description}`
      : "";
    lines.push(`  - ${item.affordance.verb} ${t.on} ${entityName} (${item.entity.id})${description}`);
  }
  return section(t.section, lines);
}

function describePerceptText(r: RankedPercept, t: Prompts["percepts"]): string {
  const payload = r.percept.stimulus.payload;
  if (typeof payload === "string") return payload;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const rec = payload as Record<string, unknown>;
    if (typeof rec["text"] === "string") return rec["text"] as string;
    try {
      return JSON.stringify(rec);
    } catch {
      return t.unreadable;
    }
  }
  return String(payload);
}

function formatDistance(km: number): string {
  if (km < 0.001) return `${Math.round(km * 100_000)}cm`;
  if (km < 1) return `${Math.round(km * 1000)}m`;
  return `${km.toFixed(1)}km`;
}

function describeNeedIntensity(value: number, critical: number, t: Prompts["needs"]["intensity"]): string {
  if (value >= critical) return t.critical;
  if (value >= 0.75) return t.strong;
  if (value >= 0.5) return t.medium;
  return t.slight;
}
