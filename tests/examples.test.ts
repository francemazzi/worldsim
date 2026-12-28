import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

it("examples that await at the top level are .mts, or tsx cannot start them", () => {
  const files = readdirSync("examples").map((name) => join("examples", name, "index.ts")).filter((file) => existsSync(file));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    expect(readFileSync(file, "utf8"), file).not.toMatch(/^(await|(const|let) .*= await)\b/m);
  }
});
