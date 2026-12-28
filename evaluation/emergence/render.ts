/**
 * Checks the runs of a study and draws them: `npx tsx evaluation/emergence/render.ts [file.json]`.
 * The chart goes next to the data. It fails if in one of the runs the shock did not happen.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import { renderChart } from "./chart.js";
import { studyProblems, type StudyRun } from "./experiment.js";
import { reportOf } from "./report.js";

const file = process.argv[2] ?? fileURLToPath(new URL("../../docs/public/emergence-balanced.json", import.meta.url));
const { runs } = JSON.parse(readFileSync(file, "utf8")) as { runs: StudyRun[] };

const problems = studyProblems(runs);
if (problems.length > 0) throw new Error(`Nothing drawn:\n${problems.join("\n")}`);

const svg = renderChart(runs);
writeFileSync(file.replace(/\.json$/, ".svg"), svg);
writeFileSync(file.replace(/\.json$/, ".png"), new Resvg(svg, { fitTo: { mode: "zoom", value: 2 } }).render().asPng());
console.log(reportOf(runs));
