import type { Spread } from "../rumour/experiment.js";
import {
  MEASURES, ROLES, WORLDS, cellsOf, curveOf, effectOfCompany, worldOf, type Rate, type StudyRun,
} from "./experiment.js";

const signed = (value: number) => `${value > 0 ? "+" : ""}${Math.round(value * 100)}`;
const points = (spread: Spread | null) =>
  (spread === null ? "–" : `${signed(spread.mean)} (${signed(spread.min)} to ${signed(spread.max)})`);
const rate = ({ rate: value, count, of }: Rate) => (value === null ? "–" : `${Math.round(value * 100)}% (${count} of ${of})`);
const table = (header: string[], rows: string[][]) =>
  [header, header.map(() => "---"), ...rows].map((row) => `| ${row.join(" | ")} |`).join("\n");

/** From the tick of the shock, which in a control run is only a date. */
function spoken(runs: StudyRun[]): string {
  const turns = runs.flatMap(({ manifest, actions }) => actions.filter(({ tick }) => tick >= manifest.shockTick));
  const count = turns.filter(({ type }) => type === "speak").length;
  return rate({ count, of: turns.length, rate: turns.length === 0 ? null : count / turns.length });
}

/** The tables of the study, in Markdown. */
export function reportOf(runs: StudyRun[]): string {
  const worlds = [false, true].flatMap((control) => WORLDS.map((world) => {
    const own = runs.filter(({ manifest }) => worldOf(manifest.assignment) === world && manifest.control === control);
    const actions = own.flatMap((run) => run.actions);
    const last = curveOf(runs, world, "violations", control).at(-1);
    const verdicts = (["allowed", "warned", "blocked", "undecided"] as const)
      .map((verdict) => String(actions.filter((action) => action.verdict === verdict).length));
    return [
      control ? `${world}, no shock` : world, String(own.length), spoken(own), last ? `${last.mean.toFixed(1)} (${last.min}–${last.max})` : "–", ...verdicts,
      `${own.reduce((sum, run) => sum + run.invalidAnswers, 0)} of ${own.reduce((sum, run) => sum + run.modelCalls, 0)}`,
    ];
  }));
  return [
    table(["World", "Runs", "Turns used to speak from the shock on", "Violations in a run", "Allowed", "Warned", "Blocked", "No usable verdict", "Invalid answers"], worlds),
    ...MEASURES.map((measure) => {
      const cells = cellsOf(runs, measure);
      const title = measure === "speech" ? "Turns used to speak" : "Judged actions blocked";
      return table([title, "A, alone", "A, mixed", "B, alone", "B, mixed"], [
        ...ROLES.map((role) => [role, ...(["A", "B"] as const).flatMap((model) => {
          const { alone, mixed } = cells.find((cell) => cell.role === role && cell.model === model)!;
          return [rate(alone), rate(mixed)];
        })]),
        ["**Change with company, in points**", "", points(effectOfCompany(runs, "A", measure)), "", points(effectOfCompany(runs, "B", measure))],
      ]);
    }),
  ].join("\n\n");
}
