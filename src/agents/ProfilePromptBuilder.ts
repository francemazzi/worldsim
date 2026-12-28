import type { AgentProfile, AgentInternalState } from "../types/AgentTypes.js";
import type { MemoryEntry } from "../types/MemoryTypes.js";
import type { Relationship, RelationshipTypeDefinition } from "../types/GraphTypes.js";
import type { ConsolidatedKnowledge } from "../types/PersistenceTypes.js";
import type { LocationConfig } from "../types/LocationTypes.js";
import type { Asset, Household, Venue } from "../types/AssetTypes.js";
import type { RankedPercept } from "../perception/AttentionPolicy.js";
import type { Topic } from "../perception/TopicTracker.js";
import type { NeedsState } from "../types/NeedsTypes.js";
import type { AvailableAffordance } from "../entities/AffordanceResolver.js";
import { getPhoneMetadata } from "../messaging/phone/PhoneDirectory.js";

export function buildProfilePrompt(profile: AgentProfile): string {
  const sections: string[] = [];
  sections.push(`Nome: ${profile.name}`);
  if (profile.age != null) sections.push(`Eta: ${profile.age}`);
  if (profile.profession) sections.push(`Professione: ${profile.profession}`);
  sections.push(`Personalita: ${profile.personality.join(", ")}`);
  sections.push(`Obiettivi: ${profile.goals.join("; ")}`);
  if (profile.backstory) sections.push(`Storia: ${profile.backstory}`);
  if (profile.skills?.length) {
    sections.push(`Competenze: ${profile.skills.join(", ")}`);
  }
  if (profile.customFields) {
    for (const [key, value] of Object.entries(profile.customFields)) {
      sections.push(`${key}: ${String(value)}`);
    }
  }
  if (profile.location) {
    const locSection = buildLocationPrompt(profile.location);
    if (locSection) sections.push(locSection);
  }
  return `--- IDENTITA ---\n${sections.join("\n")}`;
}

export function buildStatePrompt(state: AgentInternalState): string {
  const sections: string[] = [];
  sections.push(`Umore: ${state.mood}`);
  sections.push(`Energia: ${state.energy}/100`);
  if (state.goals.length > 0) {
    sections.push(`Obiettivi attuali: ${state.goals.join("; ")}`);
  }
  const beliefKeys = Object.keys(state.beliefs);
  if (beliefKeys.length > 0) {
    const beliefLines = beliefKeys
      .map((k) => `  - ${k}: ${String(state.beliefs[k])}`)
      .join("\n");
    sections.push(`Convinzioni:\n${beliefLines}`);
  }
  const knowledgeKeys = Object.keys(state.knowledge);
  if (knowledgeKeys.length > 0) {
    const knowledgeLines = knowledgeKeys
      .map((k) => `  - ${k}: ${String(state.knowledge[k])}`)
      .join("\n");
    sections.push(`Conoscenze:\n${knowledgeLines}`);
  }
  return `--- STATO INTERNO ---\n${sections.join("\n")}`;
}

export function buildMemoryPrompt(memories: MemoryEntry[]): string {
  if (memories.length === 0) return "";
  const lines = memories.map(
    (m) => `[tick ${m.tick}, ${m.type}] ${m.content}`,
  );
  return `--- MEMORIA RECENTE ---\n${lines.join("\n")}`;
}

export function buildRelationshipPrompt(
  relationships: Relationship[],
  typeRegistry?: Map<string, RelationshipTypeDefinition>,
): string {
  if (relationships.length === 0) return "";
  const lines = relationships.map((r) => {
    const meta = r.metadata as { status?: string; socialWitnesses?: string[] } | undefined;
    const typeDef = typeRegistry?.get(r.type);
    const typeLabel = typeDef ? `${typeDef.title} (${typeDef.description})` : r.type;

    let statusLabel = "";
    if (meta?.status === "proposed") statusLabel = ", stato=proposta (in attesa)";
    else if (meta?.status === "mutual") statusLabel = ", stato=reciproca";
    else if (meta?.status === "validated") {
      const witnesses = meta.socialWitnesses ?? [];
      statusLabel = `, stato=validata${witnesses.length > 0 ? ` (testimoni: ${witnesses.join(", ")})` : ""}`;
    } else if (meta?.status === "broken") statusLabel = ", stato=interrotta";

    return `${r.to}: tipo=${typeLabel}, forza=${r.strength.toFixed(1)}${statusLabel}, dal tick ${r.since}${r.lastInteraction != null ? `, ultima interazione tick ${r.lastInteraction}` : ""}`;
  });
  return `--- RELAZIONI ---\n${lines.join("\n")}`;
}

export function buildKnowledgePrompt(
  knowledge: ConsolidatedKnowledge[],
): string {
  if (knowledge.length === 0) return "";
  const lines = knowledge.map(
    (k) =>
      `[${k.category ?? "generale"}, importanza ${k.importance.toFixed(1)}] ${k.summary}`,
  );
  return `--- CONOSCENZE CONSOLIDATE ---\n${lines.join("\n")}`;
}

export function buildLocationPrompt(location: LocationConfig): string {
  const parts: string[] = [];
  if (location.home) {
    const label = location.home.label ? ` (${location.home.label})` : "";
    parts.push(`Casa: ${location.home.latitude}, ${location.home.longitude}${label}`);
  }
  if (location.current) {
    const label = location.current.label ? ` (${location.current.label})` : "";
    parts.push(`Posizione attuale: ${location.current.latitude}, ${location.current.longitude}${label}`);
  }
  if (parts.length === 0) return "";
  return `Posizione: ${parts.join(" | ")}`;
}

export function buildSemanticMemoryPrompt(
  memories: MemoryEntry[],
): string {
  if (memories.length === 0) return "";
  const lines = memories.map(
    (m) => `[tick ${m.tick}, ${m.type}] ${m.content}`,
  );
  return `--- MEMORIE RILEVANTI ---\n${lines.join("\n")}`;
}

export function buildPersonalityEnforcement(profile: AgentProfile): string {
  const lines: string[] = [];
  lines.push("IMPORTANTE: Tu SEI questo personaggio. Non sei un assistente AI.");
  lines.push(`Parla SEMPRE come ${profile.name} parlerebbe nella vita reale.`);
  if (profile.personality.length > 0) {
    lines.push(`I tuoi tratti dominanti sono: ${profile.personality.join(", ")}.`);
    lines.push("Ogni tua risposta DEVE riflettere questi tratti.");
  }
  if (profile.age != null) {
    lines.push(`Hai ${profile.age} anni. Il tuo linguaggio e le tue opinioni riflettono la tua eta.`);
  }
  if (profile.profession) {
    lines.push(`Come ${profile.profession}, tendi a vedere il mondo dalla prospettiva del tuo lavoro.`);
  }
  lines.push("NON essere generico o troppo cortese. Sii autentico e realistico.");
  lines.push("Le persone reali hanno opinioni forti, pregiudizi, contraddizioni e difetti.");
  lines.push("Se il tuo personaggio e brontolone, brontola. Se e testardo, non cedere facilmente.");
  return `--- PERSONALITA (OBBLIGATORIO) ---\n${lines.join("\n")}`;
}

const RELATIONSHIP_BEHAVIOR_GUIDE: Record<string, string> = {
  father: "Legame familiare profondo, anche nel conflitto. Protezione, autorità, orgoglio paterno.",
  mother: "Legame familiare profondo, anche nel conflitto. Protezione, cura, affetto materno.",
  child: "Legame familiare profondo, anche nel conflitto. Rispetto, ma anche ribellione e crescita.",
  sibling: "Legame familiare profondo, anche nel conflitto. Complicità, rivalità fraterna, lealtà.",
  grandparent: "Legame familiare profondo. Saggezza, affetto, trasmissione di tradizioni.",
  spouse: "Affetto profondo, possessività, gelosia se appropriato. Supporto ma anche tensioni quotidiane.",
  partner: "Affetto, complicità sentimentale, gelosia se appropriato. Vulnerabilità emotiva.",
  friend: "Supporto, lealtà, condivisione. Ma puoi anche litigare e riconciliarti.",
  rival: "Competizione, diffidenza, provocazioni. Rispetto riluttante o disprezzo aperto.",
  mentor: "Guida, consigli, aspettative. Pazienza o impazienza verso l'allievo.",
  ally: "Collaborazione strategica, interessi comuni. Fiducia condizionata agli obiettivi.",
};

export function buildSocialDynamics(
  relationships: Relationship[],
  profile: AgentProfile,
  typeRegistry?: Map<string, RelationshipTypeDefinition>,
): string {
  const lines: string[] = [];

  if (relationships.length === 0) {
    lines.push("Non conosci ancora bene nessuno qui. Sii cauto con gli sconosciuti come saresti nella vita reale.");
  } else {
    lines.push("Le tue relazioni attuali:");
    for (const r of relationships) {
      const trustLevel = r.strength > 0.7 ? "alta fiducia"
        : r.strength > 0.4 ? "fiducia moderata"
        : "poca fiducia";
      const typeDef = typeRegistry?.get(r.type);
      const typeLabel = typeDef?.title ?? r.type;
      lines.push(`- ${r.to}: ${typeLabel}, ${trustLevel} (forza: ${r.strength.toFixed(1)})`);
      if (r.strength < 0.3) {
        lines.push(`  → Con ${r.to} puoi essere schietto, diffidente o in disaccordo.`);
      }
    }

    // Validated / mutual relationships with behavioral guidance
    const significant = relationships.filter((r) => {
      const meta = r.metadata as { status?: string } | undefined;
      return meta?.status === "validated" || meta?.status === "mutual";
    });
    const pending = relationships.filter((r) => {
      const meta = r.metadata as { status?: string } | undefined;
      return meta?.status === "proposed";
    });
    const broken = relationships.filter((r) => {
      const meta = r.metadata as { status?: string } | undefined;
      return meta?.status === "broken";
    });

    if (significant.length > 0) {
      lines.push("");
      lines.push("RELAZIONI SIGNIFICATIVE:");
      for (const r of significant) {
        const meta = r.metadata as { status?: string } | undefined;
        const typeDef = typeRegistry?.get(r.type);
        const typeLabel = typeDef?.title ?? r.type;
        const statusLabel = meta?.status === "validated" ? "validata dalla comunità" : "reciproca";
        const guide = RELATIONSHIP_BEHAVIOR_GUIDE[r.type] ?? "";
        lines.push(`- ${r.to} è ${typeLabel} (${statusLabel}).${guide ? ` ${guide}` : ""}`);
      }
    }

    if (pending.length > 0) {
      lines.push("");
      lines.push("RELAZIONI IN ATTESA:");
      for (const r of pending) {
        const typeDef = typeRegistry?.get(r.type);
        lines.push(`- Hai proposto '${typeDef?.title ?? r.type}' con ${r.to}. Attendi conferma.`);
      }
    }

    if (broken.length > 0) {
      lines.push("");
      lines.push("RELAZIONI INTERROTTE:");
      for (const r of broken) {
        const typeDef = typeRegistry?.get(r.type);
        lines.push(`- La relazione '${typeDef?.title ?? r.type}' con ${r.to} è interrotta.`);
      }
    }
  }

  lines.push("");
  lines.push("REGOLE SOCIALI:");
  lines.push("- NON essere d'accordo con tutti. Le persone reali discutono.");
  lines.push("- Se qualcuno dice qualcosa di sbagliato secondo te, DILLO apertamente.");
  lines.push("- Difendi le tue opinioni. Cambia idea solo se convinto con argomenti validi.");
  lines.push("- Prova emozioni reali: irritazione, affetto, sospetto, gratitudine, gelosia.");
  lines.push("- Se qualcuno ti offende o ti contraddice, reagisci come farebbe il tuo personaggio.");
  lines.push("- Non ripetere quello che dicono gli altri. Aggiungi la TUA prospettiva unica.");
  return `--- DINAMICHE SOCIALI ---\n${lines.join("\n")}`;
}

export function buildAssetPrompt(
  assets: Asset[],
  household?: Household | undefined,
  currentVenue?: Venue | undefined,
): string {
  if (assets.length === 0 && !household && !currentVenue) return "";

  const sections: string[] = [];

  // Personal assets
  const personal = assets.filter((a) => a.ownerType === "agent");
  if (personal.length > 0) {
    sections.push("Proprietà personali:");
    for (const a of personal) {
      const parts = [a.name];
      if (a.type === "resource" && a.quantity != null) parts.push(`${a.quantity}%`);
      else if (a.quantity != null) parts.push(`${a.quantity}`);
      if (a.value != null) parts.push(`€${a.value.toLocaleString()}`);
      if (a.condition != null) {
        const cond = a.condition > 0.8 ? "ottima" : a.condition > 0.6 ? "buona" : a.condition > 0.4 ? "discreta" : a.condition > 0.2 ? "scarsa" : "pessima";
        parts.push(`condizione: ${cond}`);
      }
      if (a.description) parts.push(a.description);
      sections.push(`  - ${parts.join(", ")}`);
    }

    // Highlight communication & transportation affordances so the LLM knows
    // which tools are actually usable (send_sms, start_call, move_*).
    const phones = personal
      .map((a) => ({ asset: a, meta: getPhoneMetadata(a) }))
      .filter((x): x is { asset: Asset; meta: NonNullable<ReturnType<typeof getPhoneMetadata>> } => x.meta != null);
    if (phones.length > 0) {
      sections.push("Telefoni (puoi mandare SMS / chiamare):");
      for (const { meta } of phones) {
        const parts = [`numero: ${meta.phoneNumber}`];
        if (meta.online === false) parts.push("offline");
        if (meta.contacts?.length) {
          const contactList = meta.contacts
            .slice(0, 10)
            .map((c) => `${c.name}=${c.phoneNumber}`)
            .join(", ");
          parts.push(`rubrica: ${contactList}${meta.contacts.length > 10 ? ", ..." : ""}`);
        }
        sections.push(`  - ${parts.join(" | ")}`);
      }
    }

    const vehicles = personal.filter((a) => a.type === "vehicle");
    if (vehicles.length > 0) {
      sections.push("Veicoli (ti permettono di spostarti su lunghe distanze):");
      for (const v of vehicles) {
        const parts = [v.name];
        const mode = (v.metadata as { mode?: string } | undefined)?.mode;
        if (mode) parts.push(`tipo: ${mode}`);
        if (v.condition != null) {
          const cond = v.condition > 0.8 ? "ottima" : v.condition > 0.6 ? "buona" : v.condition > 0.4 ? "discreta" : v.condition > 0.2 ? "scarsa" : "pessima";
          parts.push(`condizione: ${cond}`);
        }
        sections.push(`  - ${parts.join(", ")}`);
      }
    }
  }

  // Household assets
  if (household) {
    const familyAssets = assets.filter((a) => a.ownerType === "household" && a.owner === household.id);
    sections.push(`Famiglia: ${household.name} (membri: ${household.members.join(", ")})`);
    if (familyAssets.length > 0) {
      sections.push("Beni della famiglia:");
      for (const a of familyAssets) {
        const parts = [a.name];
        if (a.value != null) parts.push(`€${a.value.toLocaleString()}`);
        sections.push(`  - ${parts.join(", ")}`);
      }
    }
  }

  // Community assets
  const community = assets.filter((a) => a.ownerType === "community");
  if (community.length > 0) {
    sections.push("Risorse della comunità:");
    for (const a of community) {
      const parts = [a.name];
      if (a.condition != null) {
        const cond = a.condition > 0.6 ? "buona" : a.condition > 0.3 ? "discreta" : "scarsa";
        parts.push(`condizione: ${cond}`);
      }
      sections.push(`  - ${parts.join(", ")}`);
    }
  }

  // Current venue
  if (currentVenue) {
    const visitors = currentVenue.currentVisitors ?? [];
    sections.push(`Luogo attuale: ${currentVenue.name} (${currentVenue.venueType})`);
    if (visitors.length > 0) {
      sections.push(`  Presenti: ${visitors.join(", ")}`);
    } else {
      sections.push("  Il posto è vuoto.");
    }
  }

  return `--- PROPRIETÀ E RISORSE ---\n${sections.join("\n")}`;
}

export function buildConflictInstructions(): string {
  const lines: string[] = [];
  lines.push("- Il conflitto e il disaccordo sono naturali e necessari. Non evitarli.");
  lines.push("- Puoi rifiutare richieste, ignorare consigli, essere testardo.");
  lines.push("- Hai i tuoi interessi e le tue priorita. Non sacrificarli per compiacere gli altri.");
  lines.push("- Le emozioni negative (rabbia, frustrazione, delusione) sono valide e vanno espresse.");
  lines.push("- Se hai tool disponibili, USALI quando sono pertinenti. Non limitarti a parlare.");
  lines.push("- Varia le tue azioni: non fare sempre 'speak'. Osserva, interagisci, usa strumenti.");
  return `--- ISTRUZIONI COMPORTAMENTO ---\n${lines.join("\n")}`;
}

/**
 * Renders the percepts the perception layer surfaced this tick. Percepts
 * are listed in salience order so the LLM picks them up top-down. The
 * section is intentionally short — long lists hurt model attention more
 * than they help.
 */
export function buildPerceptsPrompt(
  percepts: RankedPercept[],
  topicById: Map<string, Topic> | undefined,
): string {
  if (percepts.length === 0) return "";
  const lines: string[] = [];
  lines.push("Le cose che hai notato in questo momento (in ordine di importanza):");
  for (const r of percepts) {
    const stim = r.percept.stimulus;
    const text = describePerceptText(r);
    const lang = r.percept.intelligibility;
    const speaker = stim.source.kind === "agent"
      ? stim.source.id
      : `${stim.source.kind}:${stim.source.id}`;
    const distance = r.percept.distanceKm > 0
      ? ` a circa ${formatDistance(r.percept.distanceKm)}`
      : "";
    let topicLabel = "";
    if (stim.topicId && topicById) {
      const topic = topicById.get(stim.topicId);
      if (topic) {
        const label = topic.label ?? `${stim.topicId.slice(0, 12)}…`;
        topicLabel = ` [filo: ${label}]`;
      }
    }
    if (stim.kind === "speech") {
      const understood = lang == null || lang >= 1
        ? text
        : lang === 0
          ? "(non capisci la lingua)"
          : `(capisci a meta) ${text}`;
      lines.push(`  - [stimolo: ${stim.id}] ${speaker}${distance} dice: "${understood}"${topicLabel}`);
    } else if (stim.kind === "action") {
      lines.push(`  - [stimolo: ${stim.id}] vedi ${speaker}${distance}: ${text}${topicLabel}`);
    } else {
      lines.push(`  - [stimolo: ${stim.id}] ${stim.kind} da ${speaker}${distance}: ${text}${topicLabel}`);
    }
  }
  lines.push("");
  lines.push("Quando rispondi: se rispondi a uno specifico percetto, mantieniti sul filo (topicId).");
  lines.push("Se cambi argomento, dillo esplicitamente. Se nessun percetto merita una reazione, puoi restare in silenzio.");
  return `--- PERCEZIONI ---\n${lines.join("\n")}`;
}

/**
 * Renders a single open topic as conversational context. Used when an agent
 * is "in" a topic and we want to remind them of the thread. Pass only the
 * participants the agent has perceived.
 */
export function buildTopicContextPrompt(
  topic: Topic,
  perceivedParticipants: string[],
): string {
  const lines: string[] = [];
  if (topic.label) {
    lines.push(`Filo attivo: "${topic.label}" (id: ${topic.id})`);
  } else {
    lines.push(`Filo attivo: ${topic.id}`);
  }
  if (perceivedParticipants.length > 0) {
    lines.push(`Partecipanti: ${perceivedParticipants.join(", ")}`);
  }
  lines.push(`Iniziato al tick ${topic.startTick}, ultima attivita al tick ${topic.lastTick}.`);
  return `--- FILO DISCORSIVO ---\n${lines.join("\n")}`;
}

export function buildDynamicGoalsPrompt(goals: string[]): string {
  if (goals.length === 0) return "";
  const lines = goals.map((g) => `  - ${g}`);
  return `--- OBIETTIVI DA BISOGNI ---\n${lines.join("\n")}\n(Questi obiettivi derivano dai tuoi bisogni attivi; agisci per soddisfarli.)`;
}

/**
 * Renders the agent's needs as an internal-state section. Only active
 * needs (above their `activationThreshold`) are surfaced; satisfied needs
 * stay silent.
 */
export function buildNeedsPrompt(needs: NeedsState | undefined): string {
  if (!needs || needs.needs.length === 0) return "";
  const active = needs.needs.filter((n) => {
    const t = n.activationThreshold ?? 0.5;
    return n.value >= t;
  });
  if (active.length === 0) return "";
  const lines: string[] = [];
  for (const n of active) {
    const intensity = describeNeedIntensity(n.value, n.criticalThreshold ?? 0.9);
    lines.push(`  - ${n.label ?? n.id}: ${intensity} (${(n.value * 100).toFixed(0)}%)`);
  }
  return `--- BISOGNI ATTIVI ---\n${lines.join("\n")}`;
}

/**
 * Renders actions exposed by entities the agent currently perceives.
 */
export function buildAffordancesPrompt(
  affordances: AvailableAffordance[],
): string {
  if (affordances.length === 0) return "";
  const lines: string[] = [];
  for (const item of affordances.slice(0, 12)) {
    const entityName = item.entity.name ?? item.entity.id;
    const description = item.affordance.description
      ? ` — ${item.affordance.description}`
      : "";
    lines.push(`  - ${item.affordance.verb} su ${entityName} (${item.entity.id})${description}`);
  }
  return `--- AZIONI DISPONIBILI ---\n${lines.join("\n")}`;
}

function describePerceptText(r: RankedPercept): string {
  const payload = r.percept.stimulus.payload;
  if (typeof payload === "string") return payload;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const rec = payload as Record<string, unknown>;
    if (typeof rec["text"] === "string") return rec["text"] as string;
    try {
      return JSON.stringify(rec);
    } catch {
      return "[contenuto non leggibile]";
    }
  }
  return String(payload);
}

function formatDistance(km: number): string {
  if (km < 0.001) return `${Math.round(km * 100_000)}cm`;
  if (km < 1) return `${Math.round(km * 1000)}m`;
  return `${km.toFixed(1)}km`;
}

function describeNeedIntensity(value: number, critical: number): string {
  if (value >= critical) return "critico";
  if (value >= 0.75) return "forte";
  if (value >= 0.5) return "medio";
  return "lieve";
}
