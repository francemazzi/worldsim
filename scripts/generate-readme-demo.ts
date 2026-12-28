/**
 * Draws the README animation from the saved output of a real run.
 *
 *   npx tsx examples/water-rationing/index.mts > docs/public/water-rationing-run.txt
 *   npm run readme:demo
 *
 * Every line of dialogue comes from that file. Only the timing is invented. Needs ffmpeg.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const DOCS = join(dirname(fileURLToPath(import.meta.url)), "../docs/public");
const RUN = join(DOCS, "water-rationing-run.txt");
const OUTPUT = join(DOCS, "water-rationing-demo.gif");

const WIDTH = 960;
const HEIGHT = 540;
const FEED_TOP = 84;
const FEED_BOTTOM = HEIGHT - 20;
const TEXT_X = 96;
const LINE_HEIGHT = 23;
const CHARS_PER_LINE = 102;
/** The animation stops after this tick, to stay short. The text file has the whole run. */
const LAST_TICK = 2;
const COLORS = ["#f97316", "#3b82f6", "#22c55e", "#a855f7", "#ec4899", "#14b8a6"];

interface Entry {
  kind: "speech" | "gesture" | "notice";
  speaker: string;
  lines: string[];
  tick: number;
}

function wrap(text: string): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    if (line && line.length + word.length + 1 > CHARS_PER_LINE) {
      lines.push(line);
      line = "";
    }
    line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
}

function parseRun(output: string): { title: string; subtitle: string; ticks: number; entries: Entry[] } {
  const [title = "", subtitle = "", ...rest] = output.trim().split("\n");
  const entries: Entry[] = [];
  let tick = 0;
  for (const line of rest) {
    const header = /^── tick (\d+) ──$/.exec(line);
    const speech = /^([A-Z]\w+): (.+)$/.exec(line);
    const gesture = /^ {3}\(([A-Z]\w+): (.+)\)$/.exec(line);
    if (header) tick = Number(header[1]);
    else if (line.startsWith("📢 ")) {
      const text = line.slice(3).replace(/^MAYOR'S NOTICE: /, "");
      entries.push({ kind: "notice", speaker: "Mayor's notice", lines: wrap(text[0]!.toUpperCase() + text.slice(1)), tick });
    } else if (speech) entries.push({ kind: "speech", speaker: speech[1]!, lines: wrap(speech[2]!), tick });
    else if (gesture) entries.push({ kind: "gesture", speaker: gesture[1]!, lines: wrap(gesture[2]!), tick });
  }
  return { title, subtitle, ticks: tick, entries };
}

const escapeSvg = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const heightOf = (entry: Entry): number => 24 + entry.lines.length * LINE_HEIGHT + 16;

function drawEntry(entry: Entry, y: number, color: string): string {
  const notice = entry.kind === "notice";
  const text = entry.lines
    .map((line, i) =>
      `<text x="${TEXT_X}" y="${y + 40 + i * LINE_HEIGHT}" font-size="17" fill="${notice ? "#fde68a" : "#e6edf3"}"${entry.kind === "gesture" ? ' font-style="italic" fill-opacity="0.75"' : ""}>${escapeSvg(line)}</text>`)
    .join("");
  const background = notice
    ? `<rect x="24" y="${y - 6}" width="${WIDTH - 48}" height="${heightOf(entry) - 6}" rx="10" fill="#f59e0b" fill-opacity="0.12" stroke="#f59e0b" stroke-opacity="0.6" />`
    : "";
  return `${background}
    <circle cx="60" cy="${y + 24}" r="18" fill="${notice ? "#f59e0b" : color}" />
    <text x="60" y="${y + 30}" font-size="17" font-weight="700" text-anchor="middle" fill="#0d1117">${notice ? "!" : entry.speaker[0]}</text>
    <text x="${TEXT_X}" y="${y + 16}" font-size="14" font-weight="700" fill="${notice ? "#fbbf24" : color}">${escapeSvg(entry.speaker)}</text>
    ${text}`;
}

function drawFrame(run: ReturnType<typeof parseRun>, shown: Entry[], colorOf: (speaker: string) => string): string {
  const visible: Entry[] = [];
  let used = 0;
  for (const entry of [...shown].reverse()) {
    if (used + heightOf(entry) > FEED_BOTTOM - FEED_TOP) break;
    visible.unshift(entry);
    used += heightOf(entry);
  }
  let y = FEED_TOP;
  const feed = visible.map((entry) => {
    const drawn = drawEntry(entry, y, colorOf(entry.speaker));
    y += heightOf(entry);
    return drawn;
  });
  const tick = shown.at(-1)?.tick ?? 0;
  const dots = Array.from({ length: run.ticks }, (_, i) =>
    `<circle cx="${WIDTH - 32 - (run.ticks - 1 - i) * 20}" cy="35" r="6" fill="${i < tick ? "#58a6ff" : "#30363d"}" />`);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" font-family="Helvetica, Arial, sans-serif">
    <rect width="100%" height="100%" fill="#0d1117" />
    <rect width="100%" height="64" fill="#161b22" />
    <text x="24" y="30" font-size="18" font-weight="700" fill="#e6edf3">${escapeSvg(run.title)}</text>
    <text x="24" y="50" font-size="13" fill="#8b949e">${escapeSvg(run.subtitle)}</text>
    <text x="${WIDTH - 32 - run.ticks * 20}" y="40" font-size="14" text-anchor="end" fill="#8b949e">tick ${tick}</text>
    ${dots.join("")}
    ${feed.join("")}
  </svg>`;
}

const run = parseRun(readFileSync(RUN, "utf-8"));
const entries = run.entries.filter((entry) => entry.tick <= LAST_TICK);
if (entries.length === 0) throw new Error(`No dialogue found in ${RUN}`);
const speakers = [...new Set(entries.filter((e) => e.kind !== "notice").map((e) => e.speaker))];
const colorOf = (speaker: string): string => COLORS[speakers.indexOf(speaker) % COLORS.length] ?? COLORS[0]!;

const frames = mkdtempSync(join(tmpdir(), "worldsim-demo-"));
try {
  const playlist = entries.map((entry, i) => {
    const file = join(frames, `${String(i).padStart(3, "0")}.png`);
    const svg = drawFrame(run, entries.slice(0, i + 1), colorOf);
    writeFileSync(file, new Resvg(svg, { fitTo: { mode: "zoom", value: 1.5 } }).render().asPng());
    const seconds = i === entries.length - 1 ? 5 : 1.2 + entry.lines.length * 0.7;
    return `file '${file}'\nduration ${seconds.toFixed(1)}`;
  });
  const last = join(frames, `${String(entries.length - 1).padStart(3, "0")}.png`);
  const list = join(frames, "frames.txt");
  writeFileSync(list, `${playlist.join("\n")}\nfile '${last}'\n`);
  execFileSync("ffmpeg", [
    "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list,
    "-vf", "split[a][b];[a]palettegen=max_colors=64[p];[b][p]paletteuse=dither=none",
    "-fps_mode", "vfr", "-loop", "0", OUTPUT,
  ]);
} finally {
  rmSync(frames, { recursive: true, force: true });
}
console.log(`Wrote ${OUTPUT} (${entries.length} lines of dialogue, ${Math.round(statSync(OUTPUT).size / 1024)} KB)`);
