import type { Locale } from "../../../types/LocaleTypes.js";

interface NeedPatterns {
  eat: RegExp;
  drink: RegExp;
  rest: RegExp;
}

/** Words by which an action described in free text satisfies a need. */
export const needPatterns: Record<Locale, NeedPatterns> = {
  en: {
    eat: /\b(eat|eats|eating|ate|food|meal|breakfast|lunch|dinner|supper|snack)\b/i,
    drink: /\b(drink|drinks|drinking|drank|water|coffee|tea|beer|wine)\b/i,
    rest: /\b(rest|rests|resting|rested|sleep|sleeps|sleeping|slept|nap|relax|relaxing)\b/i,
  },
  // Models that are asked in Italian sometimes answer in English.
  it: {
    eat: /(\beat\b|\beating\b|\bate\b|\bfood\b|\bmangi\w*\b|\bmangia\w*\b|\bcibo\b|\bpranzo\b|\bcena\b|\bcolazion[ae]\b|\bspuntino\b)/i,
    drink: /(\bdrink\b|\bdrinking\b|\bdrank\b|\bwater\b|\bbere\b|\bbev\w*\b|\bcaff[eè]\b|\bacqua\b|\bt[eè]\b|\bbirra\b|\bvino\b)/i,
    rest: /(\brest(ing)?\b|\bsleep(ing)?\b|\bnap\b|\brelax\b|\bripos\w*\b|\bdorm\w*\b|\bpisolino\b)/i,
  },
};
