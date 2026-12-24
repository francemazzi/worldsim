import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

export interface Snippet {
  file: string;
  /** 1-based line of the first line of code in the Markdown file. */
  line: number;
  code: string;
  skipped: boolean;
}

export interface SnippetError {
  file: string;
  line: number;
  message: string;
}

/** Names a guide may use without declaring them, because an earlier step of the page did. */
const CONTEXT: Record<string, string> = {
  engine: "WorldEngine",
  world: "WorldEngine",
  llm: "LLMConfig",
  memoryStore: "MemoryStore",
  graphStore: "GraphStore",
};

/** Code the reader is expected to supply. Anything else that is undeclared is an error. */
const PLACEHOLDER_TYPES = ["Database"];
const PLACEHOLDERS = [
  "censor",
  "createWeatherPlugin",
  "db",
  "generateWeather",
  "hasLineOfSight",
  "metrics",
  "myDb",
  "myPlugin",
  "scenario",
  "sendToExternalService",
];

/** Partial snippets, recognised by their first line and checked against the type they belong to. */
const FRAGMENTS: Array<{ pattern: RegExp; type: string }> = [
  { pattern: /^\w+: \{/, type: "WorldConfig" },
  { pattern: /^async on[A-Z]\w*\(/, type: "WorldSimPlugin" },
];

export function listMarkdownFiles(root: string): string[] {
  const files = ["README.md"];
  for (const dir of ["docs", "examples", "evaluation"]) {
    for (const entry of readdirSync(join(root, dir), { recursive: true, encoding: "utf-8" })) {
      // Audits are dated snapshots: their code is evidence, not a guide.
      const isExcluded = /(^|[\\/])(node_modules|\.vitepress|audits)[\\/]/.test(entry);
      if (entry.endsWith(".md") && !isExcluded) files.push(join(dir, entry));
    }
  }
  return files.filter((file) => existsSync(join(root, file))).sort();
}

export function extractSnippets(markdown: string, file: string): Snippet[] {
  const snippets: Snippet[] = [];
  let open: { fence: string; indent: number; snippet: Snippet | null; lines: string[] } | null = null;

  markdown.split(/\r?\n/).forEach((text, index) => {
    const fence = /^(\s*)(`{3,}|~{3,})\s*(.*)$/.exec(text);
    if (!open) {
      if (!fence) return;
      const [lang, ...flags] = fence[3]!.trim().split(/\s+/);
      open = {
        fence: fence[2]!,
        indent: fence[1]!.length,
        lines: [],
        snippet:
          lang === "ts" || lang === "typescript"
            ? { file, line: index + 2, code: "", skipped: flags.includes("no-check") }
            : null,
      };
      return;
    }
    if (fence && fence[2]!.startsWith(open.fence) && fence[3] === "") {
      if (open.snippet) snippets.push({ ...open.snippet, code: open.lines.join("\n") });
      open = null;
      return;
    }
    open.lines.push(text.slice(Math.min(open.indent, text.length - text.trimStart().length)));
  });

  return snippets;
}

/** Type-checks snippets against the current sources, so no build is needed. */
export function checkSnippets(root: string, snippets: Snippet[]): SnippetError[] {
  const configPath = join(root, "tsconfig.check.json");
  const config = ts.parseJsonConfigFileContent(
    ts.readConfigFile(configPath, ts.sys.readFile).config,
    { ...ts.sys, readDirectory: () => [] },
    root,
    undefined,
    configPath,
  );
  const entry = join(root, "src/index.ts");
  const exported = exportedNames(entry, config.options);

  const modules = new Map<string, { snippet: Snippet; source: string }>();
  snippets.forEach((snippet, index) => {
    if (snippet.skipped) return;
    modules.set(join(root, `__doc_snippet_${index}.ts`), {
      snippet,
      source: toModule(snippet.code, exported),
    });
  });

  const host = ts.createCompilerHost(config.options);
  const { fileExists, readFile, getSourceFile } = host;
  host.fileExists = (name) => modules.has(name) || fileExists(name);
  host.readFile = (name) => modules.get(name)?.source ?? readFile(name);
  host.getSourceFile = (name, target, ...rest) => {
    const module = modules.get(name);
    return module
      ? ts.createSourceFile(name, module.source, target, true)
      : getSourceFile(name, target, ...rest);
  };

  const program = ts.createProgram([...modules.keys()], config.options, host);
  const errors: SnippetError[] = [];
  for (const [name, { snippet }] of modules) {
    const source = program.getSourceFile(name);
    const syntactic = program.getSyntacticDiagnostics(source);
    const diagnostics = syntactic.length > 0 ? syntactic : program.getSemanticDiagnostics(source);
    for (const diagnostic of diagnostics) {
      // Line 0 is the generated header, so line 1 is the first line of the snippet.
      const generated = source!.getLineAndCharacterOfPosition(diagnostic.start ?? 0).line;
      const lastLine = snippet.code.split("\n").length;
      errors.push({
        file: snippet.file,
        line: snippet.line + Math.min(Math.max(generated, 1), lastLine) - 1,
        message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
      });
    }
  }
  return errors;
}

export function checkDocs(root: string): { checked: number; skipped: Snippet[]; errors: SnippetError[] } {
  const snippets = listMarkdownFiles(root).flatMap((file) =>
    extractSnippets(readFileSync(join(root, file), "utf-8"), relative(root, join(root, file))),
  );
  const skipped = snippets.filter((snippet) => snippet.skipped);
  return { checked: snippets.length - skipped.length, skipped, errors: checkSnippets(root, snippets) };
}

function exportedNames(entry: string, options: ts.CompilerOptions): Set<string> {
  const source = ts.createSourceFile(entry, readFileSync(entry, "utf-8"), options.target ?? ts.ScriptTarget.ES2022);
  const names = new Set<string>();
  source.forEachChild((node) => {
    if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
      for (const element of node.exportClause.elements) names.add(element.name.text);
    }
  });
  return names;
}

function toModule(code: string, exported: Set<string>): string {
  const firstLine = code.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
  const fragment = FRAGMENTS.find(({ pattern }) => pattern.test(firstLine));
  const body = fragment ? `${code}\n};` : code;
  const open = fragment ? `const _fragment: Partial<${fragment.type}> = {` : "";

  const { used, declared } = collectNames(`${open}\n${body}`);
  const context = Object.keys(CONTEXT).filter((name) => used.has(name) && !declared.has(name));
  const placeholderTypes = PLACEHOLDER_TYPES.filter((name) => used.has(name) && !declared.has(name));
  const placeholders = PLACEHOLDERS.filter((name) => used.has(name) && !declared.has(name));
  const needed = new Set([...used, ...context.map((name) => CONTEXT[name]!)]);
  const imports = [...needed].filter((name) => exported.has(name) && !declared.has(name));

  const header = [
    `import { ${imports.join(", ")} } from "worldsim";`,
    ...context.map((name) => `declare const ${name}: ${CONTEXT[name]};`),
    ...placeholders.map((name) => `declare const ${name}: any;`),
    ...placeholderTypes.map((name) => `type ${name} = any;`),
    open,
  ].join(" ");
  return `${header}\n${body}\nexport {};\n`;
}

function collectNames(code: string): { used: Set<string>; declared: Set<string> } {
  const used = new Set<string>();
  const declared = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      const parent = node.parent;
      const isMember =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertySignature(parent) && parent.name === node);
      if (!isMember) used.add(node.text);
    }
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isClassDeclaration(node) ||
        ts.isInterfaceDeclaration(node) ||
        ts.isTypeAliasDeclaration(node) ||
        ts.isImportSpecifier(node) ||
        ts.isParameter(node)) &&
      node.name &&
      ts.isIdentifier(node.name)
    ) {
      declared.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile("snippet.ts", code, ts.ScriptTarget.ES2022, true));
  return { used, declared };
}
