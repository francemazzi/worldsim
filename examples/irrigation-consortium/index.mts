/**
 * Two ways to share the same water, from the same past. No model, no key, no network:
 *
 *   npm run build && npx tsx examples/irrigation-consortium/index.mts
 *
 * People are scripted. The engine decides who knows what, and the code in water.mts who gets what.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FORK_AT, RUNS, compareWeeks, newsIn, runWeek } from "./demo.mjs";

const directory = process.argv[2] ?? mkdtempSync(join(tmpdir(), "irrigation-"));
const cubic = (value: number | undefined): string => Math.round(value ?? 0).toLocaleString("en").padStart(9);
const row = (label: string, values: string[]): void => console.log(`  ${label.padEnd(26)}${values.join(" ")}`);

console.log(`\n  One reservoir, two farms, 14 half days. At tick ${FORK_AT} the consortium starts to share the water.\n`);
const books = [];
// In turn, because the others start from the first one.
for (const name of RUNS) books.push(await runWeek(directory, name));
const { metrics, runs } = await compareWeeks(directory);

row("Cubic metres", RUNS.map((name) => name.padStart(9)));
row("At the start", books.map(({ initial }) => cubic(initial)));
row("+ inflow", books.map(({ inflow }) => cubic(inflow)));
row("- lost to the air", books.map(({ losses }) => cubic(losses)));
row("- to the fields", books.map(({ withdrawn }) => cubic(withdrawn)));
row("= at the end", books.map(({ final }) => cubic(final)));
row("Northern farm, 30 ha", metrics["north"]!.last.map(cubic));
row("Southern farm, 10 ha", metrics["south"]!.last.map(cubic));
row("Needed and not given", metrics["unmet"]!.last.map(cubic));
row("Below a quarter of need", metrics["scarce"]!.last.map(cubic));
row("Shares contested", metrics["contested"]!.last.map(cubic));
console.log("\n  The last two lines count the half days of each farm, 28 in all.");

console.log("\n  Heard that the water is running out, by tick:");
for (const name of RUNS) {
  const { delivered } = await newsIn(join(directory, name));
  row(name, [["technician", "consortium", "farm-south", "farm-north"].map((id) => `${id} ${delivered[id] ?? "never"}`).join(", ")]);
}
console.log(`\n  First difference from ${RUNS[0]}: ${runs.slice(1).map(({ runId, divergence }) => `${runId} at tick ${divergence?.tick}`).join(", ")}.`);
console.log(`  Journals: ${directory}\n`);
