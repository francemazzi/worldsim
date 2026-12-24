import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkSnippets, extractSnippets } from "../../scripts/lib/docSnippets.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

function check(...blocks: string[]) {
  const markdown = blocks.map((block) => `\`\`\`ts\n${block}\n\`\`\``).join("\n\n");
  return checkSnippets(root, extractSnippets(markdown, "guide.md"));
}

describe("extractSnippets", () => {
  it("keeps TypeScript blocks, their line numbers and the no-check flag", () => {
    const markdown = [
      "# Title",
      "```bash",
      "npm test",
      "```",
      "- item",
      "  ```typescript",
      "  const a = 1;",
      "  ```",
      "```ts no-check",
      "...",
      "```",
    ].join("\n");

    expect(extractSnippets(markdown, "guide.md")).toEqual([
      { file: "guide.md", line: 7, code: "const a = 1;", skipped: false },
      { file: "guide.md", line: 10, code: "...", skipped: true },
    ]);
  });
});

describe("checkSnippets", () => {
  it("accepts complete snippets, page context and partial configuration", () => {
    expect(
      check(
        'import { WorldEngine } from "worldsim";\n\nconst world = new WorldEngine({ worldId: "demo", llm });',
        'engine.pauseAgent("ada", "test");',
        'interaction: {\n  mode: "perception",\n}',
      ),
    ).toEqual([]);
  }, 30_000);

  it("reports the Markdown line of each problem", () => {
    const errors = check(
      'import { Missing } from "worldsim";',
      'engine\n  .noSuchMethod();',
      'interaction: {\n  mode: "telepathy",\n}',
      "const broken = {;",
      "undeclared();",
    );

    expect(errors.map(({ line }) => line)).toEqual([2, 7, 12, 17, 21]);
    expect(errors[0]!.message).toContain("Missing");
    expect(errors[1]!.message).toContain("noSuchMethod");
  }, 30_000);
});
