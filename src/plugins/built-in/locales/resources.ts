import type { Locale } from "../../../types/LocaleTypes.js";

const en = {
  useEntity: "Really use a thing of the world: drink from the well, take a fruit. Quantities are limited. Describing the gesture in words has no effect.",
  entityId: "The id of the thing to use, as in AVAILABLE ACTIONS",
  verb: "The action, for example drink or eat",
  noEntity: (id: string): string => `"${id}" does not exist.`,
  noVerb: (name: string, verb: string, verbs: string): string =>
    `You cannot "${verb}" with ${name}. You can: ${verbs || "nothing"}.`,
  tooFar: (name: string): string => `${name} is too far away.`,
  missing: (verb: string, labels: string): string => `For "${verb}" this is missing: ${labels}.`,
  unusable: (verb: string): string => `"${verb}" cannot be used.`,
  notEnough: (name: string, needed: number, left: number): string =>
    `${name} does not have enough: ${needed} needed, ${left} left.`,
};

const it: typeof en = {
  useEntity: "Usa davvero una cosa del mondo: bere dal pozzo, prendere un frutto. Le quantità sono limitate. Descrivere il gesto a parole non ha effetto.",
  entityId: "L'id della cosa da usare, come in AZIONI DISPONIBILI",
  verb: "L'azione, per esempio drink o eat",
  noEntity: (id) => `"${id}" non esiste.`,
  noVerb: (name, verb, verbs) => `Con ${name} non puoi fare "${verb}". Puoi: ${verbs || "niente"}.`,
  tooFar: (name) => `${name} è troppo lontano.`,
  missing: (verb, labels) => `Per "${verb}" manca: ${labels}.`,
  unusable: (verb) => `"${verb}" non è utilizzabile.`,
  notEnough: (name, needed, left) => `${name} non basta: servono ${needed}, restano ${left}.`,
};

export const resourceTexts: Record<Locale, typeof en> = { en, it };
