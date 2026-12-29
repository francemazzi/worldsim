// @ts-expect-error jsdom has no types of its own.
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { StudioServer } from "../../src/studio/StudioServer.js";
import { useDirectory } from "../replay/helpers.js";
import { recordSquare } from "../replay/square.js";

const SCRIPT = readFileSync(new URL("../../src/studio/ui/app.js", import.meta.url), "utf8");
const directory = useDirectory();
let server: StudioServer;
let page: any;
afterEach(async () => {
  page.window.close();
  await server.close();
});

/** The page over the real server, with a recorded run behind it. */
async function open(options: Parameters<typeof recordSquare>[1] = {}) {
  const engine = await recordSquare(directory(), options);
  server = new StudioServer({ engine, port: 0 });
  await server.start();
  page = new JSDOM('<div id="app"></div>', { runScripts: "outside-only", pretendToBeVisual: true, url: "http://localhost/" });
  const { window } = page;
  window.HTMLCanvasElement.prototype.getContext = () => null;
  const handlers: Record<string, (data?: unknown) => void> = {};
  window.io = () => ({ on: (name: string, handler: () => void) => { handlers[name] = handler; }, emit: () => {} });
  window.fetch = (path: string) => fetch(`http://127.0.0.1:${server.getPort()}${path}`);
  window.eval(SCRIPT);
  handlers["connect"]!();
  const text = (selector: string): string => window.document.querySelector(selector)?.textContent.replace(/\s+/g, " ").trim() ?? "";
  const shows = async (selector: string, expected: string): Promise<void> => {
    await expect.poll(() => text(selector), { timeout: 3000 }).toContain(expected);
  };
  const click = (selector: string): void => window.document.querySelector(selector).click();
  await shows("#nav", "Event Log");
  click("#nav [data-nav=events]");
  await expect.poll(() => window.document.querySelectorAll("[data-why]").length, { timeout: 3000 }).toBeGreaterThan(0);
  return { text, shows, click };
}

describe("the view Why did they act?", () => {
  it("goes from an action to its source and to its effect", async () => {
    const { text, shows, click } = await open();
    click('[data-why="bruno:3:1"]');
    await shows("#why-action", "bruno heard it 3");
    expect(text("#why-read")).toContain("T2 ada news 2");
    expect(text("#why-read")).toContain("strongest, taken as the cause");
    expect(text("#why-rules")).toContain("took effect");
    expect(text("#why-effects")).toContain("to ada bruno heard it 3");
    expect(text("#why-cost")).toContain("1 request, 0 from the cache");

    click('#why-read [data-why="ada:2:1"]');
    await shows("#why-action", "news 2");
    expect(text("#why-effects")).toContain("bruno");
    click("#panel-back");
    await shows("#why-action", "bruno heard it 3");
    click("#panel-close");
    expect(text("#page")).toContain("Event Log");
    await expect.poll(() => text("#panel")).toBe("");
  });

  it("shows the rule that blocked an action", async () => {
    const { text, shows, click } = await open({
      config: { governance: { mode: "enforce", checks: [({ actorId }) => (actorId === "ada" ? { verdict: "blocked", reason: "nobody speaks" } : undefined)] } },
    });
    click('[data-why="ada:2:1"]');
    await shows("#why-rules", "nobody speaks");
    expect(text("#why-effects")).toContain("Nothing: it was blocked.");
  });

  it("says how to record a run that has no journal", async () => {
    const { shows, click } = await open({ config: { journal: undefined } });
    click('[data-why="bruno:3:1"]');
    await shows("#panel", "This run is not recorded");
  });
});
