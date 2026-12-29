import type { AgentConfig } from "../../types/AgentTypes.js";
import type { JournalManifest } from "../../types/JournalTypes.js";
import type { Relationship } from "../../types/GraphTypes.js";
import type { Message } from "../../messaging/Message.js";
import { isPrivateMessage, type MessageMetadata } from "../../messaging/Message.js";
import type { RulesContext } from "../../types/RulesTypes.js";
import type { WorldEvent } from "../../types/WorldTypes.js";
import { describeConfig } from "../../journal/describeConfig.js";
import { JOURNAL_FORMAT_VERSION, type RunJournal } from "../../journal/RunJournal.js";
import { DEFAULT_LOCALE, PROMPT_VERSION } from "../../prompts/locale.js";
import { VERSION } from "../../version.js";
import type { WorldEngineRuntime } from "./WorldEngineRuntime.js";

const NOT_RECORDED = [
  "Reads and writes of the memory, vector and persistence stores. What an agent remembered is in its prompts.",
  "What plugins keep to themselves or change outside the engine.",
  "Assets and households in the asset store. The tools that change them are recorded.",
  "The state of the model provider: the same request can get another answer.",
];

export function describeRun({ config, governanceMode, context, runId, pendingAgentConfigs, pluginRegistry, replay }: WorldEngineRuntime, journal: RunJournal): JournalManifest {
  const { secrets, content } = journal;
  const describe = (value: unknown): Record<string, unknown> => describeConfig(value, secrets) as Record<string, unknown>;
  const described = pendingAgentConfigs.map((agent) => ({ ...describe(agent), id: agent.id, role: agent.role }));
  const modelOf = ({ llm, llmTier, policy }: AgentConfig): string =>
    policy ? "none" : llm?.model ?? (llmTier === "light" ? config.lightLlm?.model : undefined) ?? config.llm.model;
  return {
    formatVersion: JOURNAL_FORMAT_VERSION,
    runId,
    worldId: context.worldId,
    engineVersion: VERSION,
    nodeVersion: process.version,
    startedAt: context.startedAt.toISOString(),
    ...(replay ? { replayOf: { runId: replay.manifest.runId, untilTick: replay.until } } : {}),
    content,
    prompts: { locale: config.locale ?? DEFAULT_LOCALE, version: PROMPT_VERSION },
    governanceMode,
    config: describe(config),
    agents: content === "full"
      ? described
      : pendingAgentConfigs.map((agent) => ({ id: agent.id, role: agent.role, model: modelOf(agent) })),
    plugins: pluginRegistry.getAll().map(({ name, version }) => ({ name, version })),
    notRecorded: content === "full" ? NOT_RECORDED : ["All texts and values. Each entry lists them under `omitted`.", ...NOT_RECORDED],
  };
}

export function recordEvent(journal: RunJournal, { type, agentId, payload, metadata }: WorldEvent): void {
  const { actionId, actionType, verdict, interventionId } = (payload ?? {}) as Record<string, unknown>;
  journal.record("event", {
    subject: agentId || undefined,
    facts: { event: type, actionId, actionType, verdict, interventionId, ...((metadata as MessageMetadata | undefined)?.channel === "direct" ? { private: true } : {}) },
    content: { payload },
  });
}

export function recordRules(journal: RunJournal, { ruleSets }: RulesContext): void {
  journal.record("rules", {
    facts: { ruleSets: ruleSets.map(({ name, version, rules }) => ({ name, version, rules: rules.map(({ id }) => id) })) },
    content: { ruleSets },
  });
}

/** Speech reaches each hearer with a message of its own: the text is written once. */
export function createMessageRecorder(journal: RunJournal): (message: Message) => void {
  let last: { message: Message; entry: string } | undefined;
  return (message) => {
    const { id, from, to, type, content, metadata } = message;
    const same = last?.message.id === id && last.message.content === content && last.message.metadata === metadata;
    const entry = journal.record("message", {
      subject: from,
      facts: { messageId: id, to, type, private: isPrivateMessage(message), actionId: metadata?.actionId, ...(same ? { sameContentAs: last!.entry } : {}) },
      content: same ? undefined : { content, metadata },
    });
    if (!same) last = { message, entry };
  };
}

/** What changed in agents, entities and relationships since the last time. */
export async function recordWorldState(runtime: WorldEngineRuntime, journal: RunJournal): Promise<void> {
  const { needsTracker, locationIndex, personAgents, agentRegistry, entityRegistry } = runtime;
  journal.recordStates("agent:state", new Map(agentRegistry.list().map((agent) => [agent.id, {
    status: agent.status,
    ...agent.getInternalState(),
    needs: needsTracker.get(agent.id),
    location: locationIndex.getLocation(agent.id),
  }])));
  journal.recordStates("entity:state", new Map(entityRegistry.list().map(({ id, ...entity }) => [id, entity])));

  const { graphStore } = runtime.config;
  if (!graphStore) return;
  const found = await Promise.all(personAgents.map(({ id }) => graphStore.getRelationships({ agentId: id })));
  const now = new Map<string, { relationship: Relationship; text: string }>();
  for (const relationship of found.flat()) {
    const { from, to, type } = relationship;
    now.set(JSON.stringify([from, to, type]), { relationship, text: JSON.stringify(relationship) });
  }
  const changed = [...now].filter(([key, { text }]) => journal.relationships.get(key) !== text).map(([, { relationship }]) => relationship);
  const ended = [...journal.relationships.keys()].filter((key) => !now.has(key)).map((key) => {
    const [from, to, type] = JSON.parse(key) as [string, string, string];
    return { from, to, type };
  });
  journal.relationships = new Map([...now].map(([key, { text }]) => [key, text]));
  if (changed.length + ended.length === 0) return;
  journal.record("relationships", {
    facts: { changed: changed.map(({ from, to, type }) => ({ from, to, type })), ended },
    content: { relationships: changed },
  });
}
