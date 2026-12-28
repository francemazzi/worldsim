import type { AgentRegistry } from "../../agents/AgentRegistry.js";
import type { Belief, BeliefChange, BeliefClaim, BeliefStep, Evidence } from "../../types/BeliefTypes.js";
import type { GraphStore } from "../../types/GraphTypes.js";
import type { AgentTool, TurnInput, WorldSimPlugin } from "../../types/PluginTypes.js";
import type { WorldContext } from "../../types/WorldTypes.js";
import type { ConfigurablePlugin, PluginRuntimeContext } from "../capabilities/ConfigurablePlugin.js";

export interface BeliefsOptions {
  /**
   * How much one piece of evidence convinces an agent, from 0 to 1, read when the agent uses it.
   * Default: {@link EVIDENCE_WEIGHTS}. `trust` is the strength of its `trusts` relationship with the
   * speaker, or 0.
   */
  weigh?: ((evidence: Evidence, agentId: string, trust: number) => number) | undefined;
  /** What each agent received and does not use in a belief is forgotten beyond this number. Default: 200. */
  maxEvidence?: number | undefined;
  /** Writes the strongest belief about each subject in the state of the agent, so in its prompt. Default: true. */
  showInPrompt?: boolean | undefined;
}

/** Modelling assumptions, not measures. */
export const EVIDENCE_WEIGHTS = {
  /** Said by somebody the agent does not trust yet. Full trust brings it to `toldByTrusted`. */
  told: 0.3,
  toldByTrusted: 0.9,
  perceived: 0.9,
  initial: 0.5,
} as const;

/** Nothing is certain: two certain beliefs that contradict each other would have no confidence at all. */
const MOST = 0.99;

interface StoredEvidence extends Evidence {
  /** Order of arrival in the world. */
  order: number;
}

interface StoredBelief extends Belief {
  order: number;
  weights: Map<string, number>;
  changes: BeliefChange[];
}

/**
 * What agents believe, apart from what is true and from what they were told.
 *
 * - Facts of the world are set by the host program. No agent sees them.
 * - Evidence is what each agent received: speech and messages it read, things it perceived.
 * - A belief is a claim that an agent bases on its own evidence. The model chooses the claim and
 *   the evidence. The confidence is computed, and the chain back to who said it can be followed.
 */
export class BeliefsPlugin implements WorldSimPlugin, ConfigurablePlugin {
  readonly name = "beliefs";
  readonly version = "1.0.0";
  readonly tools: AgentTool[] = this.createTools();

  private readonly facts = new Map<string, { subject: string; claim: string }>();
  private readonly received = new Map<string, Map<string, StoredEvidence>>();
  private readonly held = new Map<string, StoredBelief[]>();
  private agents: AgentRegistry | undefined;
  private graphStore: GraphStore | undefined;
  private tick = 0;
  private order = 0;

  constructor(private readonly options: BeliefsOptions = {}) {}

  onRuntimeReady({ agentRegistry, config }: PluginRuntimeContext): void {
    this.agents = agentRegistry;
    this.graphStore = config.graphStore;
  }

  /** The untyped `beliefs` that agents start with become typed ones. */
  async onWorldTick(tick: number): Promise<void> {
    const first = this.tick === 0;
    this.tick = tick;
    if (!first) return;
    for (const agent of this.agents?.list() ?? []) {
      if (agent.role === "person") this.importBeliefs(agent.id, agent.getInternalState().beliefs);
    }
  }

  /** Evidence is what the agent has in front of it, not everything that was sent its way. */
  async onTurnInput(agentId: string, { messages, percepts }: TurnInput, _ctx: WorldContext): Promise<void> {
    for (const { id, from, tick, content } of messages) {
      if (from !== agentId) this.receive(agentId, { id, kind: "told", tick, speakerId: from, text: plainText(content) });
    }
    for (const { stimulus, intelligibility = 1 } of percepts) {
      const { id, kind, source, tick, payload } = stimulus;
      if (source.id === agentId) continue;
      const text = plainText(payload);
      if (kind !== "speech") this.receive(agentId, { id, kind: "perceived", tick, text });
      // A voice that it does not understand tells it nothing.
      else if (intelligibility > 0) this.receive(agentId, { id, kind: "told", tick, speakerId: source.id, text });
    }
  }

  // ── What is true ────────────────────────────────────────────────

  /** What is true in the world, to compare beliefs with. It changes no belief. */
  setFact(subject: string, claim: string): void {
    this.facts.set(normal(subject), { subject, claim });
  }

  factAbout(subject: string): string | undefined {
    return this.facts.get(normal(subject))?.claim;
  }

  /** Whether the claim is the fact about its subject, word for word. Undefined when there is no such fact. */
  isTrue({ subject, claim }: Pick<Belief, "subject" | "claim">): boolean | undefined {
    const fact = this.factAbout(subject);
    return fact === undefined ? undefined : normal(fact) === normal(claim);
  }

  // ── What agents received and believe ────────────────────────────

  /** Oldest first. */
  evidenceOf(agentId: string): Evidence[] {
    return [...this.received.get(agentId)?.values() ?? []].map(publicEvidence);
  }

  beliefsOf(agentId: string): Belief[] {
    return (this.held.get(agentId) ?? []).map(publicBelief);
  }

  /** How the confidence of a belief changed, and why. */
  historyOf(beliefId: string): BeliefChange[] {
    return structuredClone(this.find(beliefId)?.changes ?? []);
  }

  /**
   * Records what an agent believes. Returns the belief, or why it is refused. The same claim with
   * new evidence makes the belief stronger.
   */
  async believe(agentId: string, claim: BeliefClaim): Promise<Belief | { error: string }> {
    const problem = this.problemWith(agentId, claim);
    if (problem) return { error: problem };
    const evidence = [...new Set(claim.evidenceIds)].map((id) => this.received.get(agentId)!.get(id)!);
    const weights = await Promise.all(evidence.map((one) => this.weigh(one, agentId)));
    // From here on nothing waits.
    return publicBelief(this.record(agentId, claim, evidence, weights));
  }

  /** Makes typed beliefs of a map of subject and claim, as in `initialState.beliefs`. */
  importBeliefs(agentId: string, beliefs: Record<string, unknown>): Belief[] {
    return Object.entries(beliefs).map(([subject, value]) => {
      const claim = plainText(value);
      const evidence = this.receive(agentId, { id: `initial:${subject}`, kind: "initial", tick: this.tick, text: claim });
      const weight = this.options.weigh?.(publicEvidence(evidence), agentId, 0) ?? EVIDENCE_WEIGHTS.initial;
      return publicBelief(this.record(agentId, { subject, claim, evidenceIds: [evidence.id] }, [evidence], [weight], false));
    });
  }

  /**
   * From a belief back to who first said it. Each speaker is followed through the belief about the
   * same subject that it had when it spoke. The last step is the origin, as far as it was recorded.
   */
  trace(beliefId: string): BeliefStep[] {
    const steps: BeliefStep[] = [];
    const visited = new Set<string>();
    let belief = this.find(beliefId);
    let agentId = belief?.agentId;
    while (agentId !== undefined && !visited.has(agentId)) {
      visited.add(agentId);
      const evidence: StoredEvidence | undefined = belief && this.firstEvidenceOf(belief);
      steps.push({
        agentId,
        ...(belief ? { belief: publicBelief(belief) } : {}),
        ...(evidence ? { evidence: publicEvidence(evidence) } : {}),
      });
      agentId = evidence?.speakerId;
      if (agentId === undefined) break;
      const { subject, claim } = belief!;
      const earlier: StoredBelief[] = (this.held.get(agentId) ?? [])
        .filter((one) => normal(one.subject) === normal(subject) && one.acquiredAtTick <= evidence!.tick && one.order < evidence!.order);
      belief = earlier.find((one) => normal(one.claim) === normal(claim)) ?? earlier.at(-1);
    }
    return steps;
  }

  // ── Helpers ─────────────────────────────────────────────────────

  private receive(agentId: string, evidence: Evidence): StoredEvidence {
    let received = this.received.get(agentId);
    if (!received) this.received.set(agentId, received = new Map());
    const known = received.get(evidence.id);
    if (known) return known;
    const stored = { ...evidence, order: ++this.order };
    received.set(evidence.id, stored);
    const limit = this.options.maxEvidence ?? 200;
    if (received.size > limit) {
      const used = new Set((this.held.get(agentId) ?? []).flatMap(({ evidenceIds }) => evidenceIds));
      const unused = [...received.keys()].filter((id) => !used.has(id));
      for (const id of unused.slice(0, Math.max(0, unused.length - limit))) received.delete(id);
    }
    return stored;
  }

  private problemWith(agentId: string, { subject, claim, evidenceIds, contradicts = [] }: Partial<BeliefClaim>): string | undefined {
    if (!isText(subject) || !isText(claim)) return "Servono un argomento e un'affermazione.";
    if (!isTextList(evidenceIds) || evidenceIds.length === 0) return "Serve almeno un id di qualcosa che hai sentito o visto.";
    if (!isTextList(contradicts)) return "contradicts deve essere una lista di id di tue convinzioni.";
    const unknown = evidenceIds.filter((id) => !this.received.get(agentId)?.has(id));
    if (unknown.length > 0) return `Non hai mai sentito né visto: ${unknown.join(", ")}.`;
    const own = this.held.get(agentId) ?? [];
    const missing = contradicts.filter((id) => !own.some((belief) => belief.id === id));
    if (missing.length > 0) return `Non sono tue convinzioni: ${missing.join(", ")}.`;
    const same = own.find((belief) => isSame(belief, { subject, claim }));
    if (same && contradicts.includes(same.id)) return "Una convinzione non può contraddire se stessa.";
    return undefined;
  }

  private async weigh(evidence: StoredEvidence, agentId: string): Promise<number> {
    const { kind, speakerId } = evidence;
    const trust = speakerId === undefined || !this.graphStore
      ? 0
      : (await this.graphStore.getRelationship(agentId, speakerId, "trusts"))?.strength ?? 0;
    if (this.options.weigh) return this.options.weigh(publicEvidence(evidence), agentId, trust);
    if (kind !== "told") return EVIDENCE_WEIGHTS[kind];
    return EVIDENCE_WEIGHTS.told + (EVIDENCE_WEIGHTS.toldByTrusted - EVIDENCE_WEIGHTS.told) * trust;
  }

  private record(
    agentId: string, { subject, claim, contradicts = [] }: BeliefClaim, evidence: StoredEvidence[], weights: number[], show = true,
  ): StoredBelief {
    let own = this.held.get(agentId);
    if (!own) this.held.set(agentId, own = []);
    let belief = own.find((one) => isSame(one, { subject, claim }));
    if (!belief) {
      belief = {
        id: `${agentId}/belief/${own.length + 1}`, agentId, subject: subject.trim(), claim: claim.trim(), confidence: 0,
        acquiredAtTick: this.tick, evidenceIds: [], contradictedBy: [], order: ++this.order, weights: new Map(), changes: [],
      };
      own.push(belief);
    }
    const added = evidence.filter(({ id }) => !belief.evidenceIds.includes(id));
    added.forEach((one) => {
      belief.evidenceIds.push(one.id);
      const weight = weights[evidence.indexOf(one)]!;
      // Somebody who repeats something does not make it more likely.
      const source = one.speakerId ?? one.id;
      belief.weights.set(source, Math.max(belief.weights.get(source) ?? 0, Math.min(MOST, Math.max(0, weight || 0))));
    });
    belief.sourceAgentId = this.firstEvidenceOf(belief)?.speakerId;

    const opposed: StoredBelief[] = [];
    for (const id of new Set(contradicts)) {
      const other = own.find((one) => one.id === id)!;
      if (belief.contradictedBy.includes(id)) continue;
      belief.contradictedBy.push(id);
      other.contradictedBy.push(belief.id);
      opposed.push(other);
    }
    this.update(belief, own, [...added.map(({ id }) => id), ...opposed.map(({ id }) => id)]);
    for (const id of belief.contradictedBy) this.update(own.find((one) => one.id === id)!, own, [belief.id]);
    if (show && this.options.showInPrompt !== false) this.show(agentId, own, belief.subject);
    return belief;
  }

  /**
   * Each source adds what the others left in doubt: `support = 1 - (1 - w1)(1 - w2)…`. What
   * contradicts takes it away: `confidence = support (1 - against) / (1 - support × against)`, the
   * chance that this one is true when at most one side is.
   */
  private update(belief: StoredBelief, own: readonly StoredBelief[], because: string[]): void {
    const support = combine([...belief.weights.values()]);
    const against = combine(belief.contradictedBy.map((id) => combine([...own.find((one) => one.id === id)!.weights.values()])));
    const confidence = (support * (1 - against)) / (1 - support * against);
    if (belief.changes.length > 0 && confidence === belief.confidence) return;
    belief.confidence = confidence;
    belief.changes.push({ tick: this.tick, confidence, because });
  }

  private show(agentId: string, own: readonly StoredBelief[], subject: string): void {
    const [strongest] = own.filter((one) => normal(one.subject) === normal(subject)).sort((a, b) => b.confidence - a.confidence);
    if (!strongest) return;
    this.agents?.get(agentId)?.updateInternalState({
      beliefs: { [own.find((one) => normal(one.subject) === normal(subject))!.subject]: `${strongest.claim} (certezza ${Math.round(strongest.confidence * 100)}%)` },
    });
  }

  private firstEvidenceOf({ agentId, evidenceIds }: StoredBelief): StoredEvidence | undefined {
    const received = this.received.get(agentId);
    return evidenceIds.map((id) => received?.get(id)).filter((one) => one !== undefined).sort((a, b) => a.order - b.order)[0];
  }

  private find(beliefId: string): StoredBelief | undefined {
    for (const own of this.held.values()) {
      const belief = own.find(({ id }) => id === beliefId);
      if (belief) return belief;
    }
    return undefined;
  }

  private createTools(): AgentTool[] {
    const agentOf = (ctx: WorldContext): string => String(ctx.metadata["currentAgentId"] ?? "");
    const claimIn = (input: unknown): BeliefClaim => (typeof input === "object" && input !== null ? input : {}) as BeliefClaim;
    const ids = { type: "array", items: { type: "string" } };
    return [
      {
        name: "recall_heard",
        effect: "read",
        description: "Ricorda le ultime cose che hai sentito, letto o visto, con il loro id e chi le ha dette.",
        inputSchema: { type: "object", properties: {} },
        execute: async (_input, ctx) => this.evidenceOf(agentOf(ctx)).slice(-20).reverse(),
      },
      {
        name: "view_beliefs",
        effect: "read",
        description: "Rivedi ciò che credi, quanto ne sei certo e da chi l'hai saputo.",
        inputSchema: { type: "object", properties: {} },
        execute: async (_input, ctx) => this.beliefsOf(agentOf(ctx)),
      },
      {
        name: "form_belief",
        effect: "simulated-write",
        description:
          "Registra ciò che credi a partire da cose che hai sentito o visto. La certezza dipende da chi le ha dette e da quante fonti hai.",
        inputSchema: {
          type: "object",
          properties: {
            subject: { type: "string", description: "Di che cosa si tratta. Usa sempre lo stesso nome per la stessa cosa" },
            claim: { type: "string", description: "Che cosa credi, in una frase breve" },
            evidenceIds: { ...ids, description: "Gli id di ciò che hai sentito o visto, come in [stimolo: ...] o in recall_heard" },
            contradicts: { ...ids, description: "Gli id delle tue convinzioni che non possono essere vere insieme a questa" },
          },
          required: ["subject", "claim", "evidenceIds"],
        },
        validate: async (input, ctx) => this.problemWith(agentOf(ctx), claimIn(input)),
        execute: async (input, ctx) => this.believe(agentOf(ctx), claimIn(input)),
      },
    ];
  }
}

function combine(weights: number[]): number {
  return 1 - weights.reduce((doubt, weight) => doubt * (1 - weight), 1);
}

const normal = (text: string): string => text.trim().replace(/\s+/g, " ").toLowerCase();
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);
const isSame = (a: Pick<Belief, "subject" | "claim">, b: Pick<Belief, "subject" | "claim">): boolean =>
  normal(a.subject) === normal(b.subject) && normal(a.claim) === normal(b.claim);

function publicEvidence({ order: _order, ...evidence }: StoredEvidence): Evidence {
  return evidence;
}

function publicBelief({ order: _order, weights: _weights, changes: _changes, ...belief }: StoredBelief): Belief {
  return { ...belief, evidenceIds: [...belief.evidenceIds], contradictedBy: [...belief.contradictedBy] };
}

/** Speech travels as JSON, with the words alone or in a field. */
function plainText(value: unknown): string {
  let content = value;
  if (typeof value === "string") {
    try {
      content = JSON.parse(value);
    } catch {
      return value;
    }
  }
  if (typeof content === "string") return content;
  const { content: inner, text } = (typeof content === "object" && content !== null ? content : {}) as Record<string, unknown>;
  if (typeof inner === "string") return inner;
  if (typeof text === "string") return text;
  return typeof value === "string" ? value : JSON.stringify(value) ?? "";
}
