import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { foreignWords, textsOf } from "../helpers/language.js";

/** Studio and the report that it shows. Its words are in English only: D-022 in docs/DECISIONS.md. */
const FOLDERS = ["../../src/studio/", "../../src/analysis/"];

describe("the language of Studio", () => {
  it("is English in every label, message and prompt", () => {
    const found: string[] = [];
    let texts = 0;
    for (const folder of FOLDERS) {
      const url = new URL(folder, import.meta.url);
      for (const name of readdirSync(url, { recursive: true, encoding: "utf8" }).filter((file) => /\.(?:ts|js|html)$/.test(file))) {
        for (const text of textsOf(name, readFileSync(new URL(name, url), "utf8"))) {
          texts++;
          for (const word of foreignWords(text)) found.push(`${name}: "${word}" in "${text.replace(/\s+/g, " ").trim().slice(0, 120)}"`);
        }
      }
    }
    expect(found).toEqual([]);
    expect(texts).toBeGreaterThan(1000);
  });

  // Labels that Studio had, and one that a page could build.
  it.each([
    "Panoramica", "Rete", "Dialogica", "Impatto policy", "Archetipi", "Narrativa", "Tematiche", "Densità finale", "Archi", "membri",
    "Grafo vuoto.", "Turni medi", "Messaggi", "risposte per agente", "Finestra", "cambiato", "Generazione...", "Citazioni emblematiche", "Nessun dato.",
  ])("does not take this for English: %s", (label) => {
    const texts = textsOf("page.js", `const page = { nome: 1 }; // commento\nshow(\`<h2 class="card-title">\${page.nome}${label}</h2>\`);`);
    expect(foreignWords(texts.join(" "))).not.toEqual([]);
    expect(foreignWords(texts.join(" ").replace(label, "Overview"))).toEqual([]);
  });
});
