import type { Percept } from "../types/PerceptionTypes.js";

/**
 * What is left of speech the perceiver does not understand: a voice, its
 * source, its distance and its volume. The words, the tags and the topic are
 * meaning, so they go. Any other percept is returned as it is.
 */
export function withoutUnintelligibleContent(percept: Percept): Percept {
  if (percept.stimulus.kind !== "speech" || percept.intelligibility !== 0) return percept;
  const { metadata: _metadata, topicId: _topicId, ...voice } = percept.stimulus;
  return { ...percept, stimulus: { ...voice, payload: "" } };
}

/** Compares the language only: a listener of `en` understands `en-GB`. */
export function understands(languages: string[], spoken: string): boolean {
  const code = primaryLanguage(spoken);
  return languages.some((language) => primaryLanguage(language) === code);
}

function primaryLanguage(tag: string): string {
  return tag.trim().toLowerCase().split("-")[0]!;
}
