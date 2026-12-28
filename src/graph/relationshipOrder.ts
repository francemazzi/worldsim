import type { Relationship } from "../types/GraphTypes.js";

/** Strongest first. Equal strengths are ordered by id, so a limit always cuts the same ones. */
export function compareRelationships(a: Relationship, b: Relationship): number {
  return b.strength - a.strength
    || compareText(a.from, b.from)
    || compareText(a.to, b.to)
    || compareText(a.type, b.type);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
