/** Equal for values that are written in the same way, whatever the order of their keys. */
export function fingerprint(value: unknown): string {
  return JSON.stringify(sorted(value === undefined ? null : JSON.parse(JSON.stringify(value) ?? "null")));
}

export function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => [key, sorted(item)]));
}

/** The part of two texts where they stop being equal. */
export function firstDifference(recorded: string, now: string): { recorded: string; now: string } {
  let at = 0;
  while (at < recorded.length && recorded[at] === now[at]) at++;
  const excerpt = (text: string): string => {
    const from = Math.max(0, at - 30);
    return `${from > 0 ? "…" : ""}${text.slice(from, at + 70)}${text.length > at + 70 ? "…" : ""}`;
  };
  return { recorded: excerpt(recorded), now: excerpt(now) };
}
