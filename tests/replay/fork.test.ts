import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { WorldConfig, WorldIntervention } from "../../src/index.js";
import { entriesOf, happened, ticksOf, useDirectory, withoutDates } from "./helpers.js";
import { createVillage } from "./village.js";

const directory = useDirectory();
const runOf = (runId: string): string => join(directory(), runId);
const filesOf = (runId: string): string[] => readdirSync(runOf(runId)).sort().map((file) => readFileSync(join(runOf(runId), file), "utf8"));
const ORIGIN = 3;
const RATIONING: WorldIntervention = { id: "rationing", atTick: ORIGIN + 1, publicEvent: { text: "One loaf each from today." } };

const record = () => createVillage({ journal: { directory: directory() }, runId: "base" }).engine.start();

async function branch(runId: string, { from = "base", untilTick = ORIGIN, intervention, ...config }: Partial<WorldConfig> & { from?: string; untilTick?: number; intervention?: WorldIntervention } = {}) {
  const village = createVillage({ journal: { directory: directory() }, runId, replay: { from: runOf(from), untilTick, then: "live" }, ...config });
  if (intervention) village.engine.intervene(intervention);
  await village.engine.start();
  return village;
}

describe("branches of a run", () => {
  it("have the same past, and differ only after their intervention", async () => {
    await record();
    const { outside } = await branch("rationed", { intervention: RATIONING });
    const [base, rationed] = [await entriesOf(runOf("base")), await entriesOf(runOf("rationed"))];
    expect(happened(rationed, 0, ORIGIN)).toEqual(happened(base, 0, ORIGIN));
    expect(happened(rationed, ORIGIN + 1, ORIGIN + 1)).not.toEqual(happened(base, ORIGIN + 1, ORIGIN + 1));
    expect(JSON.stringify((await ticksOf(runOf("rationed"))).at(-1))).not.toBe(JSON.stringify((await ticksOf(runOf("base"))).at(-1)));
    expect(outside.models).toBe(rationed.filter(({ type, tick }) => type === "model:call" && tick > ORIGIN).length);
    expect(JSON.parse(readFileSync(join(runOf("rationed"), "manifest.json"), "utf8"))).toMatchObject({ replayOf: { runId: "base", untilTick: ORIGIN } });
  });

  it("stay equal without an intervention, also side by side, and do not touch each other", async () => {
    await record();
    const base = filesOf("base");
    await branch("alone", { intervention: RATIONING });
    const alone = filesOf("alone");
    const [a, b, c] = await Promise.all([branch("a"), branch("b"), branch("c", { intervention: RATIONING })]);
    expect(withoutDates(await ticksOf(runOf("a")))).toEqual(withoutDates(await ticksOf(runOf("base"))));
    expect(withoutDates(await ticksOf(runOf("b")))).toEqual(withoutDates(await ticksOf(runOf("base"))));
    expect(withoutDates(await ticksOf(runOf("c")))).toEqual(withoutDates(await ticksOf(runOf("alone"))));
    expect(a!.engine.getTokenUsage("ada")!.lifetimeTokens).toBe(b!.engine.getTokenUsage("ada")!.lifetimeTokens);
    const memories = await Promise.all([a!, b!, c!].map(({ memoryStore }) => memoryStore.getRecent("ada", 100)));
    const live = memories.map((own) => own.filter(({ tick }) => tick > ORIGIN).map(({ id }) => id.split("/")[0]));
    expect(live.map((runs) => [...new Set(runs)])).toEqual([["a"], ["b"], ["c"]]);
    expect(filesOf("base")).toEqual(base);
    expect(filesOf("alone")).toEqual(alone);
  });

  it("cannot change the past", async () => {
    await record();
    await expect(branch("late", { intervention: { ...RATIONING, atTick: ORIGIN } })).rejects.toThrow(`at tick ${ORIGIN}`);
  });

  it("ask no model about the common past, however many they are", async () => {
    await record();
    const branches = await Promise.all(Array.from({ length: 10 }, (_, i) => branch(`branch-${i}`, { maxTicks: ORIGIN })));
    expect(branches.map(({ outside }) => outside)).toEqual(branches.map(() => ({ models: 0, embeddings: 0, calls: [] })));
    expect(branches.every(({ engine }) => engine.getContext().tickCount === ORIGIN)).toBe(true);
  });

  it("can have branches, and do without the ones that are deleted", async () => {
    await record();
    await branch("child", { intervention: RATIONING });
    await branch("sibling");
    const sibling = await ticksOf(runOf("sibling"));
    const child = await ticksOf(runOf("child"));
    rmSync(runOf("base"), { recursive: true });
    await branch("grandchild", { from: "child", untilTick: 5 });
    // The child was told about the rationing: its recording has it, the program of the grandchild does not need to.
    expect((await ticksOf(runOf("grandchild"))).slice(0, 6)).toEqual(child.slice(0, 6));
    rmSync(runOf("child"), { recursive: true });
    expect(await ticksOf(runOf("sibling"))).toEqual(sibling);
  });

  it("go on with the dice of the parent, or with their own", async () => {
    await record();
    await branch("same");
    await branch("other", { seed: "another" });
    const orders = async (runId: string, live: boolean) => (await entriesOf(runOf(runId)))
      .filter(({ type, tick }) => type === "world:order" && tick > ORIGIN === live).map(({ facts }) => facts);
    expect(await orders("same", true)).toEqual(await orders("base", true));
    expect(await orders("other", false)).toEqual(await orders("base", false));
    expect(await orders("other", true)).not.toEqual(await orders("base", true));
  });
});
