import type { Locale } from "../types/LocaleTypes.js";
import { en } from "./en.js";
import { it } from "./it.js";

/** What the engine itself writes to a model. Plugins keep their texts next to their code. */
export type Prompts = typeof en;

const packs: Record<Locale, Prompts> = { en, it };

export function promptsFor(locale: Locale): Prompts {
  return packs[locale];
}
