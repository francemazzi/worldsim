import { describe, expect, it } from "vitest";
import { InMemoryFederationTransport, planFederationResume } from "../../src/index.js";
import type { CrossWorldEnvelope, FederationTransport, WorldConfig, WorldSimPlugin } from "../../src/index.js";
import { entriesOf, happened, useDirectory } from "../replay/helpers.js";
import { letterWorlds } from "./letterWorlds.js";

const directory = useDirectory();
const { runOf, world, startTogether, run, letters, textOf, from, starting } = letterWorlds(directory);

/** Rome stops one tick before Florence. */
async function interrupted(transport: FederationTransport = new InMemoryFederationTransport()): Promise<void> {
  await run([world("roma", "r1", transport), 2], [world("firenze", "f1", transport), 3]);
}

describe("worlds that resume together", () => {
  it("receive once what was on its way, also after a second interruption", async () => {
    await interrupted();
    const plan = await planFederationResume([runOf("r1"), runOf("f1")]);
    expect(plan.ticks).toEqual({ roma: 2, firenze: 3 });
    expect(plan.inTransit.map(textOf)).toEqual(["firenze 2", "firenze 3"]);

    let [roma, firenze] = ["r1", "f1"];
    let next = plan;
    for (const [i, last] of [5, 7].entries()) {
      const transport = new InMemoryFederationTransport();
      const past = { roma: await entriesOf(runOf(roma)), firenze: await entriesOf(runOf(firenze)) };
      const { ticks, replay } = next;
      [roma, firenze] = [`r${i + 2}`, `f${i + 2}`];
      await run([world("roma", roma, transport, { replay: replay["roma"] }), last], [world("firenze", firenze, transport, { replay: replay["firenze"] }), last]);
      // The last tick of a recording also has the closing of that run.
      expect(happened(await entriesOf(runOf(roma)), 1, ticks["roma"]! - 1)).toEqual(happened(past.roma, 1, ticks["roma"]! - 1));
      expect(happened(await entriesOf(runOf(firenze)), 1, ticks["firenze"]! - 1)).toEqual(happened(past.firenze, 1, ticks["firenze"]! - 1));

      next = await planFederationResume([runOf(roma), runOf(firenze)]);
      const waiting = (worldId: string) => next.replay[worldId]!.federation!.inTransit.map(textOf);
      expect([...await letters(roma, "arrival"), ...waiting("roma")]).toEqual(from("firenze", last));
      expect([...await letters(firenze, "arrival"), ...waiting("firenze")]).toEqual(from("roma", last));
    }
  });

  it("give one effect to a message that the transport repeats", async () => {
    const sent: CrossWorldEnvelope[] = [];
    class Repeating extends InMemoryFederationTransport {
      override async publish(envelope: CrossWorldEnvelope): Promise<void> {
        sent.push(envelope);
        for (const each of [envelope, ...sent]) await super.publish(each);
      }
    }
    await interrupted(new Repeating());
    const { replay } = await planFederationResume([runOf("r1"), runOf("f1")]);
    const transport = new Repeating();
    await run([world("roma", "r2", transport, { replay: replay["roma"] }), 6], [world("firenze", "f2", transport, { replay: replay["firenze"] }), 6]);
    expect(sent.length).toBeGreaterThan(8);
    expect(await letters("r2", "arrival")).toEqual(from("firenze", 5));
    expect(await letters("f2", "arrival")).toEqual(from("roma", 6));
  });

  it("know nothing of a tick that did not end", async () => {
    const transport = new InMemoryFederationTransport();
    // As if the process ended here: the letter of tick 3 is written, and the tick is not over.
    let reached!: () => void;
    const atTheEndOfTick3 = new Promise<void>((resolve) => { reached = resolve; });
    let release!: () => void;
    const endOfTheTest = new Promise<void>((resolve) => { release = resolve; });
    const dies: WorldSimPlugin = { name: "dies", version: "1", afterTick: async (tick) => {
      if (tick !== 3) return;
      reached();
      await endOfTheTest;
    } };
    const survives: WorldSimPlugin = { name: "dies", version: "1" };
    const [roma, firenze] = [world("roma", "r1", transport, {}, dies), world("firenze", "f1", transport)];
    await startTogether(roma, firenze);
    await roma.resume();
    await firenze.resume();
    void roma.resume();
    await atTheEndOfTick3;
    for (let tick = 3; tick <= 5; tick++) await firenze.resume();
    await firenze.stop();
    expect(await letters("f1", "arrival")).toEqual(["roma 1", "roma 2"]);

    const { ticks, replay } = await planFederationResume([runOf("r1"), runOf("f1")]);
    expect(ticks).toEqual({ roma: 2, firenze: 5 });
    const again = new InMemoryFederationTransport();
    await run([world("roma", "r2", again, { replay: replay["roma"] }, survives), 5], [world("firenze", "f2", again, { replay: replay["firenze"] }), 7]);
    expect(await letters("f2", "arrival")).toEqual(from("roma", 5));
    release();
    await roma.stop();
  });

  it("refuse to go on from different places, before anything new happens", async () => {
    await interrupted();
    const first = await planFederationResume([runOf("r1"), runOf("f1")], { waitMs: 5000 });
    const transport = new InMemoryFederationTransport();
    await run([world("roma", "r2", transport, { replay: first.replay["roma"] }), 4], [world("firenze", "f2", transport, { replay: first.replay["firenze"] }), 4]);
    const second = await planFederationResume([runOf("r2"), runOf("f2")], { waitMs: 5000 });

    const refused = async (roma: WorldConfig["replay"], firenze: WorldConfig["replay"], id: string) => {
      const results = await starting([world("roma", `r-${id}`, transport, { replay: roma }), world("firenze", `f-${id}`, transport, { replay: firenze })]);
      return results.map((result) => result.status === "rejected" ? String(result.reason) : "went on");
    };
    expect(await refused(first.replay["roma"], second.replay["firenze"], "a")).toEqual([
      expect.stringContaining('World "firenze" resumes from another boundary'), expect.stringContaining('World "roma" resumes from another boundary'),
    ]);
    expect(await letters("f-a", "arrival")).toEqual([]);
    const plain = world("firenze", "f-b", transport, { replay: { from: runOf("f1"), then: "live" } });
    await plain.start();
    await expect(world("roma", "r-b", transport, { replay: first.replay["roma"] }).start()).rejects.toThrow('World "firenze" does not resume from a common boundary');
    await plain.stop();
    await expect(world("roma", "r-c", transport, { replay: { ...first.replay["roma"]!, untilTick: 1 } }).start()).rejects.toThrow("Use what planFederationResume() gives");

    const { replay } = await planFederationResume([runOf("r1"), runOf("f1")], { waitMs: 20 });
    await expect(world("roma", "r-d", new InMemoryFederationTransport(), { replay: replay["roma"] }).start()).rejects.toThrow("waited 20 ms for firenze");
  });

  it("need runs that belong together", async () => {
    await interrupted();
    await expect(planFederationResume([runOf("r1")])).rejects.toThrow("two worlds or more");
    await expect(planFederationResume([runOf("r1"), runOf("r1")])).rejects.toThrow('of the same world, "roma"');
    const transport = new InMemoryFederationTransport();
    await run([world("firenze", "f-alone", transport), 3]);
    await expect(planFederationResume([runOf("r1"), runOf("f-alone")])).rejects.toThrow("did not go on together");
    await run([world("firenze", "f-none", transport, { journal: { directory: directory(), content: "none" } }), 1]);
    await expect(planFederationResume([runOf("r1"), runOf("f-none")])).rejects.toThrow("without texts and values");
  });
});
