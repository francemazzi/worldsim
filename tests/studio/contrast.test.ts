import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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
