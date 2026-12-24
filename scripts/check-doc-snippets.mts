/**
 * Type-checks the TypeScript code blocks in README, docs/, examples/ and evaluation/.
 *
 * Mark a block that is not meant to compile with "```ts no-check".
 */
import { fileURLToPath } from "node:url";
import { checkDocs } from "./lib/docSnippets.mjs";

const { checked, skipped, errors } = checkDocs(fileURLToPath(new URL("..", import.meta.url)));

for (const error of errors) console.error(`${error.file}:${error.line} ${error.message}`);
for (const { file, line } of skipped) console.log(`skipped (no-check): ${file}:${line}`);
console.log(`${checked} snippets checked, ${skipped.length} skipped, ${errors.length} errors`);

if (checked === 0 || errors.length > 0) process.exit(1);
