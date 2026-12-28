const CREDENTIAL_KEY = /api[-_]?key|passw|secret|authori[sz]ation|credential|cookie|private[-_]?key|access[-_]?token|^token$|^headers$|^env$|^args$/i;
const CREDENTIAL_NAME = /key|token|secret|pass|auth|credential|cookie|dsn|url/i;
/** Shorter ones are placeholders like "unused", and removing them would damage ordinary words. */
const MIN_SECRET_LENGTH = 8;

/**
 * A copy of the settings that can be written to a file. The value of a setting that holds
 * credentials is removed and added to `secrets`, so that it can be removed from other texts too.
 * Functions and class instances become their name.
 */
export function describeConfig(value: unknown, secrets: Set<string>): unknown {
  if (typeof value === "string") return describeString(value, secrets);
  if (typeof value === "function") return `[function${value.name ? ` ${value.name}` : ""}]`;
  if (typeof value === "bigint" || typeof value === "symbol") return String(value);
  if (typeof value !== "object" || value === null) return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => describeConfig(item, secrets));
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return `[${value.constructor?.name ?? "object"}]`;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => {
    if (!CREDENTIAL_KEY.test(key)) return [key, describeConfig(item, secrets)];
    collectSecrets(key, item, secrets);
    return [key, "[removed]"];
  }));
}

function collectSecrets(key: string, value: unknown, secrets: Set<string>): void {
  if (typeof value === "string") {
    addSecret(value, secrets);
    // "Bearer abc" and "--api-key=abc" may be repeated elsewhere without the first part.
    const last = /[\s=]([^\s=]+)$/.exec(value)?.[1];
    if (last) addSecret(last, secrets);
    describeString(value, secrets);
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => {
      if (typeof item !== "string") return;
      const flagged = CREDENTIAL_NAME.test(item) || CREDENTIAL_NAME.test(String(value[i - 1] ?? ""));
      if (flagged && !(item.startsWith("-") && !item.includes("="))) collectSecrets(key, item, secrets);
      else describeString(item, secrets);
    });
  } else if (typeof value === "object" && value !== null) {
    for (const [name, item] of Object.entries(value)) {
      // An environment also holds ordinary words, such as NODE_ENV=production.
      if (key.toLowerCase() !== "env" || CREDENTIAL_NAME.test(name)) collectSecrets(name, item, secrets);
    }
  }
}

function addSecret(value: string, secrets: Set<string>): void {
  if (value.length >= MIN_SECRET_LENGTH) secrets.add(value);
}

/** The user, the password and the query of an address can hold credentials. */
function describeString(value: string, secrets: Set<string>): string {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value) || !URL.canParse(value)) return value;
  const url = new URL(value);
  const parts = [url.username, url.password, ...url.searchParams.values()].filter(Boolean);
  if (parts.length === 0) return value;
  for (const part of parts) {
    addSecret(part, secrets);
    addSecret(decodeURIComponentSafely(part), secrets);
  }
  url.username = "";
  url.password = "";
  url.search = "";
  return url.toString();
}

function decodeURIComponentSafely(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
