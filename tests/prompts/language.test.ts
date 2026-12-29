import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BeliefsPlugin, compileScenario, createScenario, InMemoryGraphStore, JournalReader, LocationIndex, MovementPlugin, RelationshipPlugin, WorldEngine,
} from "../../src/index.js";
import type { Locale, WorldConfig } from "../../src/index.js";
import { en } from "../../src/prompts/en.js";
import { it as italian } from "../../src/prompts/it.js";
import { PROMPT_VERSION } from "../../src/prompts/locale.js";
import { foreignWords, textsOf } from "../helpers/language.js";
import { entriesOf, useDirectory } from "../replay/helpers.js";
import { createVillage, PEOPLE } from "../replay/village.js";

const directory = useDirectory();

/** English words and names in the code that end like Italian ones. */
const KNOWN = new Set([
  "do", "too", "into", "metadata", "schema", "crypto", "sha", "stdio", "mini", "alpha", "demo", "cli", "ai", "meteo", "governor", ...PEOPLE,
  "encyclopedia", "hi", "phenomena", "video", "wikipedia",
  // Names in examples, of a place in a shared office, and the name of the demo.
  "luca", "marco", "corridoio", "atrio", "villaggio",
]);

/** The fixed sentences of a pack. Those made by functions are checked in a world that runs. */
function sentences(pack: unknown): string[] {
  if (typeof pack === "string") return pack.length > 12 ? [pack] : [];
  return pack && typeof pack === "object" ? Object.values(pack).flatMap(sentences) : [];
}

/** What the models of a village got: the messages and the tools. */
async function whatModelsGet(locale: Locale | undefined, config: Partial<WorldConfig> = {}): Promise<{ texts: string[]; prompts: string[] }> {
  const runId = `${locale ?? "default"}-${config.interaction?.mode ?? "perception"}`;
  const { engine } = createVillage({ journal: { directory: directory() }, runId, maxTicks: 5, ...(locale ? { locale } : {}), ...config });
  engine.use(new RelationshipPlugin({ graphStore: new InMemoryGraphStore() }))
    .use(new MovementPlugin(new LocationIndex()))
    .use(new BeliefsPlugin());
  await engine.start();
  const entries = await entriesOf(join(directory(), runId));
  const calls = entries.filter(({ type }) => type === "model:call").map(({ tick, subject, content }) => ({ tick, subject, messages: content!["messages"] as Array<{ role: string; content: string }> }));
  // What a scripted model wrote itself says nothing about the language of the engine.
  const messages = calls.flatMap((call) => call.messages.filter(({ role }) => role !== "assistant").map(({ content }) => content));
  const tools = entries.filter(({ type }) => type === "tool:definition").map(({ facts, content }) => JSON.stringify([facts, content]));
  return {
    texts: [...new Set([...messages, ...tools])],
    prompts: calls.filter(({ tick, subject }) => tick === 4 && subject === "ada").map((call) => call.messages.map(({ role, content }) => `[${role}]\n${content}`).join("\n\n")),
  };
}

const LEGACY: Partial<WorldConfig> = { interaction: { mode: "legacy" } };

describe("the language of the prompts", () => {
  it("is English in every text of the source", () => {
    const root = new URL("../../src/", import.meta.url);
    const found: string[] = [];
    let texts = 0;
    for (const name of readdirSync(root, { recursive: true, encoding: "utf8" })) {
      // Studio and the report have a test of their own. The built-in scenarios have names of people.
      if (!name.endsWith(".ts") || /^(?:studio|analysis)\/|^prompts\/it\.ts$|^api\/builtInScenarios\.ts$|built-in\/locales\/needs\.ts$/.test(name)) continue;
      const [source] = readFileSync(new URL(name, root), "utf8").split(/^const it: /m);
      for (const text of textsOf(name, source!)) {
        texts++;
        for (const word of foreignWords(text, KNOWN)) found.push(`${name}: "${word}" in "${text.replace(/\s+/g, " ").trim().slice(0, 120)}"`);
      }
    }
    expect(found).toEqual([]);
    expect(texts).toBeGreaterThan(2000);
  });

  it.each([["perception", {}], ["legacy", LEGACY]] as const)("is English for every model of a world that chooses nothing (%s)", async (_mode, config) => {
    const { texts } = await whatModelsGet(undefined, config);
    expect(texts.length).toBeGreaterThan(50);
    expect(texts.flatMap((text) => foreignWords(text, KNOWN).map((word) => `${word}: ${text.slice(0, 200)}`))).toEqual([]);
  });

  it.each([["perception", {}], ["legacy", LEGACY]] as const)("is never a mix of the two (%s)", async (_mode, config) => {
    const both = new Set(sentences(en).filter((text) => sentences(italian).includes(text)));
    for (const [locale, other] of [["en", italian], ["it", en]] as const) {
      const all = (await whatModelsGet(locale, config)).texts.join("\n");
      expect(sentences(other).filter((text) => !both.has(text) && all.includes(text))).toEqual([]);
    }
  });

  it.each(["en", "it"] as const)("gives a whole prompt in %s", async (locale) => {
    const { prompts } = await whatModelsGet(locale);
    expect(prompts[0]).toMatchSnapshot();
  });

  it("has the same texts in both packs", () => {
    const shape = (value: unknown): unknown =>
      Array.isArray(value) ? value.map(shape)
        : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shape(inner)]).sort())
          : typeof value;
    expect(shape(italian)).toEqual(shape(en));
  });
});

describe("the choice of a language", () => {
  const llm = { baseURL: "http://unused.test", apiKey: "test", model: "mock" };

  it("refuses one that has no texts", () => {
    expect(() => new WorldEngine({ llm, locale: "fr" as Locale })).toThrow('WorldConfig.locale is "fr": use "en" or "it".');
  });

  it("can come from a scenario", async () => {
    const asked: string[] = [];
    const plan = compileScenario({ name: "s", locale: "it", maxTicks: 1, agents: [{ id: "ada", role: "person", name: "Ada" }] });
    const chat = async (messages: Array<{ content: string }>) => {
      asked.push(messages.map(({ content }) => content).join("\n"));
      return { content: '{"actionType":"observe","content":"ok"}' };
    };
    await createScenario(plan, llm, { log: false, adapterFactory: () => ({ chat, chatWithTools: chat }) }).engine.start();
    expect(asked.join("\n")).toContain("QUANDO USARE OGNI AZIONE");
    expect(() => compileScenario({ name: "s", locale: "fr", maxTicks: 1, agents: [] })).toThrow(/locale/);
  });

  it("is in the journal, with the version of the prompts and what verdicts do", async () => {
    await createVillage({ journal: { directory: directory() }, runId: "a", maxTicks: 3, locale: "it" }).engine.start();
    await createVillage({ journal: { directory: directory() }, runId: "b", maxTicks: 3, governance: { mode: "observe" } }).engine.start();
    const manifestOf = async (runId: string) => (await JournalReader.open(join(directory(), runId))).manifest;
    expect(await manifestOf("a")).toMatchObject({ prompts: { locale: "it", version: PROMPT_VERSION }, governanceMode: "enforce" });
    expect(await manifestOf("b")).toMatchObject({ prompts: { locale: "en", version: PROMPT_VERSION }, governanceMode: "observe" });
  });
});
