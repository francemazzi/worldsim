import { MODEL, OLLAMA } from "./ollama.js";

/** Fails, and does not skip, when the model is not there: a skipped run looks like a passed one. */
export default async function requireOllama(): Promise<void> {
  let names: string[];
  try {
    const response = await fetch(`${OLLAMA}/api/tags`);
    names = ((await response.json()) as { models: { name: string }[] }).models.map((m) => m.name);
  } catch (error) {
    throw new Error(`Ollama does not answer at ${OLLAMA}. Start it and try again.`, { cause: error });
  }
  if (!names.includes(MODEL)) {
    throw new Error(`Ollama has no model "${MODEL}". Run: ollama pull ${MODEL}`);
  }
  console.log(`Local model: ${MODEL}`);
}
