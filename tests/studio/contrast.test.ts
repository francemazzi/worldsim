import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { knownMoodLabels, moodValence } from "../../src/analysis/moodValence.js";

const read = (name: string): string => readFileSync(new URL(`../../src/studio/ui/${name}`, import.meta.url), "utf8");
const css = read("style.css").replace(/\/\*[\s\S]*?\*\//g, "");
const script = read("app.js");

const variables = new Map([...css.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{3,6})\b/gi)].map(([, name, hex]) => [name!, hex!]));
const resolve = (value: string): string => variables.get(/var\((--[\w-]+)\)/.exec(value)?.[1] ?? "") ?? value.trim();

/** WCAG 2.2, relative luminance. */
function luminance(color: string): number {
  const hex = color.length === 4 ? [...color.slice(1)].map((digit) => digit + digit).join("") : color.slice(1);
  const [r, g, b] = [0, 2, 4].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

/** What text can stand on when its own rule gives it no background. */
const SURFACES = ["--bg", "--bg-surface", "--bg-hover"].map((name) => variables.get(name)!);
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => {
  const value = (property: RegExp): string | undefined => property.exec(body!)?.[1];
  return {
    selector: selector!.trim(),
    color: value(/(?:^|[;\s])color:\s*([^;]+)/),
    background: value(/(?:^|[;\s])background:\s*([^;]+)/),
    opacity: value(/(?:^|[;\s])opacity:\s*([^;]+)/),
  };
});
const backgroundOf = (selector: string): string | undefined => rules.find((rule) => rule.selector === selector)?.background;

describe("the colours of Studio", () => {
  it("measures contrast as WCAG does", () => {
    expect(contrast("#fff", "#000000")).toBe(21);
    expect(contrast("#ffffff", "#58a6ff")).toBeCloseTo(2.53, 2);
  });

  it("give text a contrast of 4.5:1", () => {
    const low: string[] = [];
    const check = (where: string, color: string, backgrounds: string[]): void => {
      for (const background of backgrounds) {
        const ratio = contrast(resolve(color), resolve(background));
        if (ratio < 4.5) low.push(`${where}: ${resolve(color)} on ${resolve(background)} is ${ratio.toFixed(2)}`);
      }
    };
    for (const { selector, color, background } of rules) {
      if (color && /#|var\(/.test(color)) check(selector, color, background && background !== "none" ? [background] : SURFACES);
      // It keeps the colour of the rule that it changes.
      else if (background && selector.startsWith(".btn")) check(selector, "#ffffff", [background]);
    }
    for (const [, color] of script.matchAll(/style="(?:[^"]*;)?color:(var\([^)]+\)|#\w+)/g)) check("app.js", color!, SURFACES);
    expect(low).toEqual([]);
    expect(rules.filter(({ color }) => color).length).toBeGreaterThan(20);
    expect(backgroundOf(".btn")).toBeDefined();
  });

  it("are not washed out where something is disabled, and are not changed inside the page", () => {
    expect(rules.filter(({ opacity }) => opacity && Number(opacity) < 1).map(({ selector }) => selector)).toEqual([]);
    expect(script.match(/<button[^>]*style="[^"]*(?:background|color)/g)).toBeNull();
  });

  it("show where the focus is", () => {
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--accent\)/);
    expect(css).not.toMatch(/outline:\s*(none|0)/);
    for (const surface of SURFACES) expect(contrast(variables.get("--accent")!, surface)).toBeGreaterThan(3);
  });
});

describe("the colours of the charts", () => {
  /** What a colour looks like with each kind of colour blindness, at its strongest: Machado, Oliveira and Fernandes, 2009. */
  const SEEN_BY = {
    everyone: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
    protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
    deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
    tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
  };
  function oklab(hex: string, seen: number[][]): number[] {
    const rgb = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    const dot = (row: number[], by: number[]): number => row.reduce((sum, value, i) => sum + value * by[i]!, 0);
    const light = seen.map((row) => Math.min(1, Math.max(0, dot(row, rgb))));
    const cones = [[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]]
      .map((row) => Math.cbrt(dot(row, light)));
    return [[0.2104542553, 0.793617785, -0.0040720468], [1.9779984951, -2.428592205, 0.4505937099], [0.0259040371, 0.7827717662, -0.808675766]]
      .map((row) => dot(row, cones));
  }
  /** The distance in OKLab, times 100. Below 8 two colours are easily taken for each other. */
  function distance(a: string, b: string, seen: number[][]): number {
    const [from, to] = [oklab(a, seen), oklab(b, seen)];
    return 100 * Math.hypot(...from.map((value, i) => value - to[i]!));
  }
  const block = (name: string): string => new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`).exec(script)![1]!;
  const colorsOf = (name: string): string[] => block(name).match(/#[0-9a-f]{6}/g)!;
  const SETS: [string, number][] = [["MOOD_STEPS", 5], ["ACTIONS", 5], ["COUNT_STEPS", 5], ["FOLLOW_COLORS", 3]];

  it("measures what colour blindness does", () => {
    expect(distance("#000000", "#ffffff", SEEN_BY.everyone)).toBeCloseTo(100, 0);
    // Two greens of the former energy chart.
    expect(distance("#3fb950", "#56d364", SEEN_BY.everyone)).toBeLessThan(8);
    expect(distance("#00a888", "#e24d8b", SEEN_BY.everyone)).toBeGreaterThan(20);
    expect(distance("#00a888", "#e24d8b", SEEN_BY.deuteranopia)).toBeLessThan(8);
  });

  it.each(SETS)("can be told apart by everyone: %s", (name, count) => {
    const colors = colorsOf(name);
    expect(colors).toHaveLength(count);
    const close: string[] = [];
    for (const [who, seen] of Object.entries(SEEN_BY)) {
      colors.forEach((a, i) => colors.slice(i + 1).forEach((b) => {
        if (distance(a, b, seen) < 8) close.push(`${a} and ${b}, ${who}: ${distance(a, b, seen).toFixed(1)}`);
      }));
    }
    expect(close).toEqual([]);
  });

  it("stand out from the page", () => {
    // The lowest count is dark on purpose, and its number is written on it.
    const colors = [...colorsOf("MOOD_STEPS"), ...colorsOf("ACTIONS"), ...colorsOf("FOLLOW_COLORS"), ...colorsOf("COUNT_STEPS").slice(1)];
    for (const color of colors) expect(contrast(color, variables.get("--bg")!), color).toBeGreaterThanOrEqual(3);
  });

  it.each(["MOOD_STEPS", "COUNT_STEPS"])("leave what is written on them readable: %s", (name) => {
    const inks = { dark: "#0d1117", light: "#ffffff" };
    for (const [key, hex] of Object.entries(inks)) expect(script).toContain(`${key}: "${hex}"`);
    const pairs = [...block(name).matchAll(/color: "(#\w+)", ink: INK\.(dark|light)/g)];
    expect(pairs).toHaveLength(5);
    for (const [, color, ink] of pairs) expect(contrast(color!, inks[ink as keyof typeof inks]), color).toBeGreaterThanOrEqual(4.5);
  });

  it("follow the valence that the analysis gives to a mood", () => {
    const table = /const MOOD_VALENCE = \{([\s\S]*?)\};/.exec(script)![1]!;
    const shown = Object.fromEntries([...table.matchAll(/(\w+): (-?[\d.]+)/g)].map(([, mood, valence]) => [mood, Number(valence)]));
    expect(shown).toEqual(Object.fromEntries(knownMoodLabels().map((mood) => [mood, moodValence(mood)])));
  });
});
