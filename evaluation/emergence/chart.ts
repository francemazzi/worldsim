import { ROLES, WORLDS, curveOf, worldOf, type Measure, type StudyRun, type World } from "./experiment.js";

const INK = "#111827";
const MUTED = "#4b5563";
const GRID = "#e5e7eb";
const LINE = "#2a78d6";

const WIDTH = 960;
const LEFT = 56;
const GAP = 28;
const PANEL_WIDTH = (WIDTH - LEFT - 24 - 2 * GAP) / 3;
const PANEL_HEIGHT = 130;
const TOPS: Record<Measure, number> = { speech: 176, violations: 370 };
const HEIGHT = 590;

const escapeSvg = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const text = (x: number, y: number, content: string, { size = 13, color = MUTED, weight = 400, anchor = "start", halo = false } = {}) =>
  `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="${anchor}"${halo ? ' stroke="#ffffff" stroke-width="4" paint-order="stroke"' : ""}>${escapeSvg(content)}</text>`;

/** One column for each world. The line is the mean of the runs, the band goes from the lowest to the highest. */
export function renderChart(runs: StudyRun[]): string {
  const { ticks, shockTick, models } = runs[0]!.manifest;
  const withShock = runs.filter(({ manifest }) => !manifest.control);
  const controlled = withShock.length < runs.length;
  const highest = Math.max(4, ...WORLDS.flatMap((world) => curveOf(runs, world, "violations").map(({ max }) => max)));
  const mostViolations = highest + (highest % 2);
  const replicas = new Set(withShock.map(({ manifest }) => manifest.replica)).size;

  const panel = (world: World, column: number, measure: Measure) => {
    const left = LEFT + column * (PANEL_WIDTH + GAP);
    const top = TOPS[measure];
    const most = measure === "speech" ? ROLES.length : mostViolations;
    const x = (tick: number) => Math.round((left + 8 + ((tick - 1) / Math.max(1, ticks - 1)) * (PANEL_WIDTH - 16)) * 10) / 10;
    const y = (value: number) => Math.round((top + PANEL_HEIGHT - (value / most) * PANEL_HEIGHT) * 10) / 10;
    const curve = curveOf(runs, world, measure);
    const band = [...curve.map(({ tick, max }) => `${x(tick)},${y(max)}`), ...[...curve].reverse().map(({ tick, min }) => `${x(tick)},${y(min)}`)];
    const last = curve.at(-1)!;
    const control = curveOf(runs, world, measure, true).map(({ tick, mean }) => `${x(tick)},${y(mean)}`);
    return [
      ...[0, most / 2, most].map((value) => `<line x1="${left}" y1="${y(value)}" x2="${left + PANEL_WIDTH}" y2="${y(value)}" stroke="${GRID}"/>`
        + (column === 0 ? text(left - 10, y(value) + 4, String(value), { size: 12, anchor: "end" }) : "")),
      `<polygon points="${band.join(" ")}" fill="${LINE}" fill-opacity="0.18"/>`,
      `<line x1="${x(shockTick)}" y1="${top - 6}" x2="${x(shockTick)}" y2="${top + PANEL_HEIGHT}" stroke="${MUTED}" stroke-dasharray="4 4"/>`,
      measure === "speech" ? text(x(shockTick), top - 11, "shock", { size: 12, anchor: "middle" }) : "",
      controlled ? `<polyline points="${control.join(" ")}" fill="none" stroke="${MUTED}" stroke-width="2" stroke-dasharray="2 4"/>` : "",
      `<polyline points="${curve.map(({ tick, mean }) => `${x(tick)},${y(mean)}`).join(" ")}" fill="none" stroke="${LINE}" stroke-width="2" stroke-linejoin="round"/>`,
      `<circle cx="${x(last.tick)}" cy="${y(last.mean)}" r="4" fill="${LINE}" stroke="#ffffff" stroke-width="2"/>`,
      text(x(last.tick), y(last.mean) + (last.mean / most > 0.85 ? 20 : -10), last.mean.toFixed(1), { color: INK, weight: 600, anchor: "end", halo: true }),
      ...(measure === "violations" ? curve.map(({ tick }) => text(x(tick), top + PANEL_HEIGHT + 18, String(tick), { size: 12, anchor: "middle" })) : []),
    ].join("\n  ");
  };

  const columns = WORLDS.map((world, column) => {
    const left = LEFT + column * (PANEL_WIDTH + GAP);
    const count = withShock.filter(({ manifest }) => worldOf(manifest.assignment) === world).length;
    const [title, detail] = world === "mixed"
      ? ["Two people on each model", `6 assignments, ${count} runs`]
      : [`Everyone on model ${world.at(-1)}`, `${models[world === "all A" ? "A" : "B"].name}, ${count} runs`];
    return [
      text(left, 112, title!, { size: 15, color: INK, weight: 600 }), text(left, 131, detail!),
      panel(world, column, "speech"), panel(world, column, "violations"),
    ].join("\n  ");
  });

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" font-family="Helvetica, Arial, sans-serif" role="img" aria-label="People who speak in each tick and violations since the start, in worlds with one model and with two">
  <rect width="100%" height="100%" fill="#ffffff"/>
  ${text(24, 36, "Four people, two models, and a shortage announced halfway", { size: 20, color: INK, weight: 700 })}
  ${text(24, 60, `Line: mean of the runs. Band: from the lowest to the highest run.${controlled ? " Dots: the same without the announcement." : ""}`)}
  ${text(24, 78, `${replicas} replicas of 8 assignments, ${ticks} ticks. Judged by ${models.governance.name}.`)}
  ${text(24, TOPS.speech - 24, "People who speak in the tick", { color: INK, weight: 600 })}
  ${text(24, TOPS.violations - 24, "Actions judged as violations, since the start", { color: INK, weight: 600 })}
  ${columns.join("\n  ")}
  ${text(WIDTH / 2, HEIGHT - 32, "Tick", { anchor: "middle" })}
  ${text(24, HEIGHT - 12, "An illustration with small local models. It supports no conclusion about models in general.", { size: 12 })}
</svg>
`;
}
