import type { Locale } from "../../../types/LocaleTypes.js";

const en = {
  recallHeard: "Recall the latest things you heard, read or saw, with their id and who said them.",
  viewBeliefs: "Review what you believe, how certain you are and who told you.",
  formBelief: "Record what you believe on the basis of things you heard or saw. The certainty depends on who said them and on how many sources you have.",
  subject: "What it is about. Always use the same name for the same thing",
  claim: "What you believe, in a short sentence",
  evidenceIds: "The ids of what you heard or saw, as in [stimulus: ...] or in recall_heard",
  contradicts: "The ids of your beliefs that cannot be true together with this one",
  noClaim: "A subject and a claim are needed.",
  noEvidence: "At least one id of something you heard or saw is needed.",
  wrongContradicts: "contradicts must be a list of ids of your beliefs.",
  unknownEvidence: (ids: string): string => `You never heard or saw: ${ids}.`,
  notYours: (ids: string): string => `These are not your beliefs: ${ids}.`,
  selfContradiction: "A belief cannot contradict itself.",
  shown: (claim: string, percent: number): string => `${claim} (certainty ${percent}%)`,
};

const it: typeof en = {
  recallHeard: "Ricorda le ultime cose che hai sentito, letto o visto, con il loro id e chi le ha dette.",
  viewBeliefs: "Rivedi ciò che credi, quanto ne sei certo e da chi l'hai saputo.",
  formBelief: "Registra ciò che credi a partire da cose che hai sentito o visto. La certezza dipende da chi le ha dette e da quante fonti hai.",
  subject: "Di che cosa si tratta. Usa sempre lo stesso nome per la stessa cosa",
  claim: "Che cosa credi, in una frase breve",
  evidenceIds: "Gli id di ciò che hai sentito o visto, come in [stimolo: ...] o in recall_heard",
  contradicts: "Gli id delle tue convinzioni che non possono essere vere insieme a questa",
  noClaim: "Servono un argomento e un'affermazione.",
  noEvidence: "Serve almeno un id di qualcosa che hai sentito o visto.",
  wrongContradicts: "contradicts deve essere una lista di id di tue convinzioni.",
  unknownEvidence: (ids) => `Non hai mai sentito né visto: ${ids}.`,
  notYours: (ids) => `Non sono tue convinzioni: ${ids}.`,
  selfContradiction: "Una convinzione non può contraddire se stessa.",
  shown: (claim, percent) => `${claim} (certezza ${percent}%)`,
};

export const beliefTexts: Record<Locale, typeof en> = { en, it };
