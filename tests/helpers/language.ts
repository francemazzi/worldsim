import ts from "typescript";

/** The endings of nearly all Italian words. Few English words have them. */
const ITALIAN = /(?:[aiou]|zione|sione|ente|ante|rete|bile|iche|ghe|nale)$/;
/** The English words, names and parts of code in this repository that end like that. Add yours if it is English. */
const ENGLISH = new Set([
  "also", "area", "data", "delta", "go", "intra", "logo", "menu", "multi", "no", "ratio", "scenario", "so", "stimuli", "to", "two", "via", "who", "you",
  "api", "aria", "auto", "gini", "io", "li", "meta", "neo", "openai", "rgba", "studio", "ui", "uri",
]);

/** The words of a text that do not look English, addresses of web pages aside. A few Italian words get through, such as "risposte". */
export function foreignWords(text: string, known: ReadonlySet<string> = new Set()): string[] {
  const words = text.replace(/https?:\/\/\S+/g, "").replace(/([a-z])(?=[A-Z])/g, "$1 ").toLowerCase().match(/\p{L}{2,}/gu) ?? [];
  return words.filter((word) => /[^a-z]/.test(word) || (ITALIAN.test(word) && !ENGLISH.has(word) && !known.has(word)));
}

/** The texts in the code. Comments and the names of variables and keys are not among them. */
export function textsOf(name: string, source: string): string[] {
  if (name.endsWith(".html")) return [source];
  const texts: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) texts.push(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(name, source, ts.ScriptTarget.Latest));
  return texts;
}
