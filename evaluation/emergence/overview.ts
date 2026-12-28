import type { RunManifest } from "./experiment.js";

type Condition = "homogeneous_a" | "homogeneous_b" | "mixed";

const FONT = "Helvetica, Arial, sans-serif";
const INK = "#111827";
const MUTED = "#4b5563";
const MODEL_A = "#2563eb";
const MODEL_B = "#c2410c";

const CARDS: { condition: Condition; title: string; subtitle: string; color: string }[] = [
  { condition: "homogeneous_a", title: "World A", subtitle: "Everyone runs on model A", color: MODEL_A },
  { condition: "homogeneous_b", title: "World B", subtitle: "Everyone runs on model B", color: MODEL_B },
  { condition: "mixed", title: "Mixed worlds", subtitle: "Two for each model, in all six ways", color: "#7c3aed" },
];

const PERSON_AGENTS = [
  { id: "scientist", name: "Dr. Chen", role: "Scientist" },
  { id: "community_anchor", name: "Morgan", role: "Community anchor" },
  { id: "conflict_mediator", name: "Jordan", role: "Conflict mediator" },
  { id: "resource_strategist", name: "Alex", role: "Resource strategist" },
];
const MIXED_ON_MODEL_A = new Set(["scientist", "community_anchor"]);

const WIDTH = 960;
const MARGIN = 32;
const GAP = 24;
const CARD_WIDTH = (WIDTH - 2 * MARGIN - 2 * GAP) / 3;
const CARD_Y = 236;
const ROW_HEIGHT = 46;
const CARD_HEIGHT = 84 + PERSON_AGENTS.length * ROW_HEIGHT + 44;
const RESULT_Y = CARD_Y + CARD_HEIGHT + 52;
const HEIGHT = RESULT_Y + 76 + 24;

function escapeSvg(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function text(
  x: number,
  y: number,
  content: string,
  { size = 14, color = INK, weight = 400, anchor = "start" } = {},
): string {
  return `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="${anchor}">${escapeSvg(content)}</text>`;
}

/** A letter instead of the model name: names have any length and used to run out of the card. */
function modelChip(letter: "A" | "B", right: number, centerY: number): string {
  const color = letter === "A" ? MODEL_A : MODEL_B;
  return `<rect x="${right - 76}" y="${centerY - 13}" width="76" height="26" rx="13" fill="${color}" fill-opacity="0.1" stroke="${color}" />
    ${text(right - 38, centerY + 5, `Model ${letter}`, { size: 13, color, weight: 700, anchor: "middle" })}`;
}

function modelOf(condition: Condition, agentId: string): "A" | "B" {
  if (condition === "mixed") return MIXED_ON_MODEL_A.has(agentId) ? "A" : "B";
  return condition === "homogeneous_a" ? "A" : "B";
}

function worldCard(card: (typeof CARDS)[number], x: number): string {
  const rows = PERSON_AGENTS.map((agent, index) => {
    const top = CARD_Y + 84 + index * ROW_HEIGHT;
    return `${text(x + 20, top + 18, agent.name, { weight: 700 })}
    ${text(x + 20, top + 35, agent.role, { size: 12, color: MUTED })}
    ${modelChip(modelOf(card.condition, agent.id), x + CARD_WIDTH - 20, top + 21)}`;
  }).join("\n    ");
  const footerY = CARD_Y + CARD_HEIGHT - 18;

  return `
  <g>
    <rect x="${x}" y="${CARD_Y}" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" rx="14" fill="#ffffff" stroke="#e5e7eb" stroke-width="1.5" />
    <rect x="${x + 20}" y="${CARD_Y}" width="48" height="4" rx="2" fill="${card.color}" />
    ${text(x + 20, CARD_Y + 36, card.title, { size: 18, color: card.color, weight: 700 })}
    ${text(x + 20, CARD_Y + 58, card.subtitle, { size: 13, color: MUTED })}
    ${rows}
    <line x1="${x + 20}" y1="${footerY - 22}" x2="${x + CARD_WIDTH - 20}" y2="${footerY - 22}" stroke="#e5e7eb" />
    ${text(x + 20, footerY, card.condition === "mixed" ? "One way of six, + a governance agent" : "+ a governance agent", { size: 13, color: MUTED })}
  </g>`;
}

function connectors(fromY: number, toY: number, arrowAtCards: boolean): string {
  const middle = (fromY + toY) / 2;
  const centers = CARDS.map((_, index) => cardX(index) + CARD_WIDTH / 2);
  const [left, center, right] = [centers[0]!, centers[1]!, centers[2]!];
  const marker = ' marker-end="url(#arrow)"';
  if (arrowAtCards) {
    return `<path d="M${center} ${fromY} V${middle} M${left} ${middle} H${right}" />
    ${centers.map((x) => `<path d="M${x} ${middle} V${toY - 2}"${marker} />`).join("\n    ")}`;
  }
  return `<path d="${centers.map((x) => `M${x} ${fromY} V${middle}`).join(" ")} M${left} ${middle} H${right}" />
    <path d="M${center} ${middle} V${toY - 2}"${marker} />`;
}

function cardX(index: number): number {
  return MARGIN + index * (CARD_WIDTH + GAP);
}

export function renderOverview({ models, ticks, shockTick }: RunManifest): string {
  const center = WIDTH / 2;
  const inner = WIDTH - 2 * MARGIN;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" font-family="${FONT}" role="img" aria-label="The same village runs in three worlds: all on model A, all on model B, and mixed in all six ways. The results are then compared.">
  <defs>
    <marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
      <polygon points="0 0, 8 4, 0 8" fill="#9ca3af" />
    </marker>
  </defs>
  <rect width="100%" height="100%" rx="16" fill="#f9fafb" />
  ${text(center, 44, "One village, two models", { size: 24, weight: 700, anchor: "middle" })}
  ${text(center, 70, "Same people, same rules. Only the language model changes.", { size: 15, color: MUTED, anchor: "middle" })}

  <rect x="${MARGIN}" y="92" width="${inner}" height="92" rx="14" fill="#ffffff" stroke="#e5e7eb" stroke-width="1.5" />
  ${text(MARGIN + 20, 122, "Shared setup", { size: 16, weight: 700 })}
  ${text(MARGIN + 20, 145, `4 villagers, 1 governance agent, ${ticks} ticks. A shortage is announced at tick ${shockTick}.`, { color: MUTED })}
  ${text(MARGIN + 20, 167, `Model A is ${models.A.name}, model B is ${models.B.name}. The governance agent runs on ${models.governance.name}.`, { size: 13, color: MUTED })}

  <g fill="none" stroke="#9ca3af" stroke-width="1.5">
    ${connectors(184, CARD_Y, true)}
    ${connectors(CARD_Y + CARD_HEIGHT, RESULT_Y, false)}
  </g>
  ${CARDS.map((card, index) => worldCard(card, cardX(index))).join("")}

  <rect x="${center - 270}" y="${RESULT_Y}" width="540" height="76" rx="14" fill="#ecfdf5" stroke="#10b981" stroke-width="1.5" />
  ${text(center, RESULT_Y + 32, "Compare each model with itself, alone and in company", { size: 16, color: "#047857", weight: 700, anchor: "middle" })}
  ${text(center, RESULT_Y + 55, "Who speaks, and what is judged a violation", { color: "#065f46", anchor: "middle" })}
</svg>`;
}
