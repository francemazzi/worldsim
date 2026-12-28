import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { simplePdf } from "../../scripts/lib/simplePdf.mjs";
import { parsePdfRules } from "../../src/rules/PdfRulesParser.js";

let directory: string;
beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "pdf-rules-")); });
afterEach(() => rmSync(directory, { recursive: true, force: true }));

it("gives the text of the file to the model, and keeps the valid rules it finds", async () => {
  const file = join(directory, "village.pdf");
  writeFileSync(file, simplePdf("Nobody waters after sunset"));
  const rule = { id: "water", priority: 1, scope: "person", instruction: "Do not water after sunset", enforcement: "hard" };
  const chat = vi.fn(async () => ({ content: `Here they are: ${JSON.stringify({ rules: [rule, { id: "broken" }] })}` }));

  const { rules, source, name } = await parsePdfRules(file, { chat, chatWithTools: chat });
  expect(JSON.stringify(chat.mock.calls)).toContain("Nobody waters after sunset");
  expect({ rules, source, name }).toEqual({ rules: [rule], source: "pdf", name: "PDF Rules: village.pdf" });
});
