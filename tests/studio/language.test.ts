import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/** Studio and the report that it shows. Its words are in English only: D-022 in docs/DECISIONS.md. */
const FOLDERS = ["../../src/studio/", "../../src/analysis/"];

/** The endings of nearly all Italian words. Few English words have them. */
const ITALIAN = /(?:[aiou]|zione|sione|ente|ante|rete|bile|iche|ghe|nale)$/;
/** The English words, names and parts of code in Studio that end like that. Add yours if it is English. */
const ENGLISH = new Set([
  "also", "area", "data", "delta", "go", "intra", "logo", "menu", "multi", "no", "ratio", "scenario", "so", "stimuli", "to", "two", "via", "who", "you",
  "api", "aria", "auto", "gini", "io", "li", "meta", "neo", "openai", "rgba", "studio", "ui", "uri",
]);

/** The words of a text that do not look English. A few Italian words get through, such as "risposte". */
function foreignWords(text: string): string[] {
  const words = text.replace(/([a-z])(?=[A-Z])/g, "$1 ").toLowerCase().match(/\p{L}{2,}/gu) ?? [];
  return words.filter((word) => /[^a-z]/.test(word) || (ITALIAN.test(word) && !ENGLISH.has(word)));
}

/** The texts in the code. Comments and the names of variables and keys are not among them. */
function textsOf(name: string, source: string): string[] {
  if (name.endsWith(".html")) return [source];
  const texts: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) texts.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(name, source, ts.ScriptTarget.Latest));
  return texts;
}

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
