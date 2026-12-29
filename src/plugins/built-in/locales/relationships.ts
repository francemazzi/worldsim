import type { Locale } from "../../../types/LocaleTypes.js";

const en = {
  /** Names of the fields in the results. */
  keys: {
    error: "error", result: "result", message: "message", type: "type", status: "status", direction: "direction",
    typeTitle: "typeTitle", strength: "strength", witnesses: "witnesses", relationships: "relationships",
  },
  results: {
    proposed: "relationship_proposed", mutual: "relationship_mutual", validated: "relationship_validated",
    broken: "relationship_broken", alreadyMutual: "relationship_already_mutual",
    alreadyValidated: "relationship_already_validated", witnessed: "testimony_recorded", none: "no_relationship",
  },
  /** Title and description. */
  types: {
    father: ["Father", "Paternal relationship: male parent"],
    mother: ["Mother", "Maternal relationship: female parent"],
    child: ["Child", "Relationship of a child with a parent"],
    sibling: ["Sibling", "Relationship between siblings"],
    grandparent: ["Grandparent", "Relationship with a grandchild"],
    spouse: ["Spouse", "Marriage"],
    partner: ["Partner", "Romantic relationship"],
    friend: ["Friend", "Friendship"],
    rival: ["Rival", "Rivalry or competition"],
    mentor: ["Mentor", "Guidance and teaching"],
    ally: ["Ally", "Strategic alliance"],
  } satisfies Record<string, [title: string, description: string]> as Record<string, [title: string, description: string]>,
  customType: (type: string): string => `Custom relationship: ${type}`,
  automatic: "automatic",
  declare: "Declare a relationship with another agent. You can use a predefined type (friend, partner, father, mother, child, sibling, grandparent, spouse, rival, mentor, ally) or describe a new one. The relationship becomes 'proposed' and the other agent must confirm it before it is mutual.",
  ownId: "Your agent ID",
  otherId: "ID of the other agent",
  declaredType: "Type of relationship (e.g. 'friend', 'father', 'partner')",
  declaredDescription: "Optional description for custom types",
  withSelf: "You cannot declare a relationship with yourself.",
  alreadyValidated: (type: string, other: string): string =>
    `The relationship '${type}' with ${other} is already validated.`,
  alreadyMutual: (type: string, other: string): string => `The relationship '${type}' with ${other} is already mutual.`,
  nowMutual: (type: string, other: string): string =>
    `${other} had already declared this relationship. Now '${type}' is mutual!`,
  nowProposed: (type: string, other: string): string =>
    `You declared '${type}' with ${other}. Waiting for the other agent to confirm it.`,
  witness: "Testify to a relationship that you observe between two agents. If it is already mutual, your testimony makes it 'validated' by the community.",
  witnessId: "Your agent ID (the witness)",
  firstId: "ID of the first agent",
  secondId: "ID of the second agent",
  witnessedType: "Type of relationship observed",
  noneOfType: (type: string, one: string, other: string): string =>
    `There is no relationship '${type}' between ${one} and ${other}.`,
  nowValidated: (type: string, one: string, other: string): string =>
    `The relationship '${type}' between ${one} and ${other} is now validated by the community thanks to your testimony.`,
  witnessed: (type: string, one: string, other: string): string =>
    `You testified to the relationship '${type}' between ${one} and ${other}. The testimony was recorded.`,
  break: "Break a relationship with another agent. You can break friendships, alliances, romantic or other relationships. The other agent will not know at once.",
  brokenType: "Type of relationship to break",
  breakReason: "Reason for breaking it (optional)",
  nothingToBreak: (type: string, other: string): string => `You do not have a relationship '${type}' with ${other} to break.`,
  nowBroken: (type: string, other: string, reason: string | undefined): string =>
    `You broke the relationship '${type}' with ${other}.${reason ? ` Reason: ${reason}` : ""}`,
  check: "Check the status of a relationship between you and another agent, or between any two agents. It shows whether the relationship is proposed, mutual, validated or broken.",
  checkedType: "Type of relationship to check (optional, all of them if omitted)",
  noneFound: (one: string, other: string): string => `No relationship found between ${one} and ${other}.`,
};

const it: typeof en = {
  keys: {
    error: "errore", result: "risultato", message: "messaggio", type: "tipo", status: "stato", direction: "direzione",
    typeTitle: "titoloTipo", strength: "forza", witnesses: "testimoni", relationships: "relazioni",
  },
  results: {
    proposed: "relazione_proposta", mutual: "relazione_reciproca", validated: "relazione_validata",
    broken: "relazione_interrotta", alreadyMutual: "relazione_gia_reciproca",
    alreadyValidated: "relazione_gia_validata", witnessed: "testimonianza_registrata", none: "nessuna_relazione",
  },
  types: {
    father: ["Padre", "Relazione paterna: genitore maschio"],
    mother: ["Madre", "Relazione materna: genitore femmina"],
    child: ["Figlio/a", "Relazione filiale"],
    sibling: ["Fratello/Sorella", "Relazione fraterna"],
    grandparent: ["Nonno/a", "Relazione con un nipote"],
    spouse: ["Coniuge", "Relazione coniugale/matrimoniale"],
    partner: ["Partner", "Relazione sentimentale"],
    friend: ["Amico/a", "Relazione di amicizia"],
    rival: ["Rivale", "Relazione di rivalità o competizione"],
    mentor: ["Mentore", "Relazione di guida e insegnamento"],
    ally: ["Alleato/a", "Relazione di alleanza strategica"],
  },
  customType: (type) => `Relazione personalizzata: ${type}`,
  automatic: "automatica",
  declare: "Dichiara una relazione con un altro agente. Puoi usare un tipo predefinito (friend, partner, father, mother, child, sibling, grandparent, spouse, rival, mentor, ally) o descriverne uno nuovo. La relazione diventa 'proposta' e deve essere confermata dall'altro agente per diventare reciproca.",
  ownId: "Il tuo ID agente",
  otherId: "ID dell'altro agente",
  declaredType: "Tipo di relazione (es. 'friend', 'father', 'partner')",
  declaredDescription: "Descrizione opzionale per tipi personalizzati",
  withSelf: "Non puoi dichiarare una relazione con te stesso.",
  alreadyValidated: (type, other) => `La relazione '${type}' con ${other} è già validata.`,
  alreadyMutual: (type, other) => `La relazione '${type}' con ${other} è già reciproca.`,
  nowMutual: (type, other) => `${other} aveva già dichiarato questa relazione. Ora '${type}' è reciproca!`,
  nowProposed: (type, other) => `Hai dichiarato '${type}' con ${other}. In attesa della conferma dall'altro agente.`,
  witness: "Testimonia una relazione che osservi tra due agenti. Se la relazione è già reciproca, la tua testimonianza la rende 'validata' dalla comunità.",
  witnessId: "Il tuo ID agente (testimone)",
  firstId: "ID del primo agente",
  secondId: "ID del secondo agente",
  witnessedType: "Tipo di relazione osservata",
  noneOfType: (type, one, other) => `Non esiste alcuna relazione '${type}' tra ${one} e ${other}.`,
  nowValidated: (type, one, other) =>
    `La relazione '${type}' tra ${one} e ${other} è ora validata dalla comunità grazie alla tua testimonianza.`,
  witnessed: (type, one, other) =>
    `Hai testimoniato la relazione '${type}' tra ${one} e ${other}. La testimonianza è stata registrata.`,
  break: "Rompi una relazione con un altro agente. Puoi rompere amicizie, alleanze, relazioni sentimentali o altre relazioni. L'altro agente non saprà immediatamente della rottura.",
  brokenType: "Tipo di relazione da rompere",
  breakReason: "Motivo della rottura (opzionale)",
  nothingToBreak: (type, other) => `Non hai una relazione '${type}' con ${other} da rompere.`,
  nowBroken: (type, other, reason) =>
    `Hai interrotto la relazione '${type}' con ${other}.${reason ? ` Motivo: ${reason}` : ""}`,
  check: "Verifica lo stato di una relazione tra te e un altro agente, o tra due agenti qualsiasi. Mostra se la relazione è proposta, reciproca, validata o interrotta.",
  checkedType: "Tipo di relazione da verificare (opzionale, tutti se omesso)",
  noneFound: (one, other) => `Nessuna relazione trovata tra ${one} e ${other}.`,
};

export const relationshipTexts: Record<Locale, typeof en> = { en, it };
