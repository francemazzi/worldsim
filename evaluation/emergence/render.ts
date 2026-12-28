/**
 * Checks the runs of a study and draws them: `npx tsx evaluation/emergence/render.ts [file.json]`.
 * The chart and the figure of the setup go next to the data. It fails if in one of the runs the shock did not happen.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import { renderChart } from "./chart.js";
import { studyProblems, type StudyRun } from "./experiment.js";
import { renderOverview } from "./overview.js";
import { reportOf } from "./report.js";

const file = process.argv[2] ?? fileURLToPath(new URL("../../docs/public/emergence-balanced.json", import.meta.url));
const { runs } = JSON.parse(readFileSync(file, "utf8")) as { runs: StudyRun[] };

const problems = studyProblems(runs);
if (problems.length > 0) throw new Error(`Nothing drawn:\n${problems.join("\n")}`);

for (const [name, svg] of [["", renderChart(runs)], ["-overview", renderOverview(runs[0]!.manifest)]] as const) {
  writeFileSync(file.replace(/\.json$/, `${name}.svg`), svg);
  writeFileSync(file.replace(/\.json$/, `${name}.png`), new Resvg(svg, { fitTo: { mode: "zoom", value: 2 } }).render().asPng());
}
console.log(reportOf(runs));
