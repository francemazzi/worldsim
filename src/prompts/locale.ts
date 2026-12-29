import type { Locale } from "../types/LocaleTypes.js";

export const DEFAULT_LOCALE: Locale = "en";

export const LOCALES = ["en", "it"] as const satisfies readonly Locale[];

/**
 * Of the texts that the engine and the built-in plugins send to a model. It is written in the
 * manifest of a journal. Change it with the texts: runs with different versions are not comparable.
 */
export const PROMPT_VERSION = "3";

/** Makes something once for each language, when it is first needed. */
export function perLocale<T>(make: (locale: Locale) => T): (locale: Locale) => T {
  const made = new Map<Locale, T>();
  return (locale) => {
    if (!made.has(locale)) made.set(locale, make(locale));
    return made.get(locale)!;
  };
}
