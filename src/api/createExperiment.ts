import { compareRuns } from "../journal/compareRuns.js";
import type { CreateExperimentOptions, Experiment, ExperimentRun } from "../types/WorldApiTypes.js";
import { SteppedWorld, connect, temporaryFolder } from "./createWorld.js";

/**
 * For studies: branches with replicas from one plan, that share their past up to a tick. The past
 * is lived once, so it costs once.
 */
export function createExperiment({ plan, setup, ...source }: CreateExperimentOptions): Experiment {
  const seed = String(source.seed ?? "worldsim");
  const recipe = { plan, seed, ...connect(source), directory: source.journal ?? temporaryFolder(), setup: setup ?? (() => {}) };
  return {
    async run({ branches, forkAt = 0, replicas = 3, metrics }) {
      if (Object.keys(branches).length === 0) throw new Error("An experiment needs one branch or more.");
      if (!Number.isInteger(forkAt) || forkAt < 0 || forkAt >= plan.maxTicks) {
        throw new Error(`forkAt must be a tick from 0 to ${plan.maxTicks - 1}, before the end of the plan, not ${forkAt}.`);
      }
      if (!Number.isInteger(replicas) || replicas < 1) throw new Error(`replicas must be a whole number, 1 or more, not ${replicas}.`);

      const past = new SteppedWorld(recipe);
      if (forkAt > 0) await past.run(forkAt);
      const runs: ExperimentRun[] = [];
      // One at a time: the limits of the provider are shared, and each world already works in parallel.
      for (const [branch, changes] of Object.entries(branches)) {
        for (let replica = 1; replica <= replicas; replica++) {
          // The same draws in the same replica of every branch.
          const world = past.fork(replica === 1 ? {} : { seed: `${seed}/${replica}` });
          const run: ExperimentRun = { branch, replica, runId: world.runId, journal: world.journal };
          runs.push(run);
          try {
            for (const change of changes) {
              if ("type" in change) world.inject(change);
              else world.intervene(change);
            }
            await world.run(plan.maxTicks - forkAt);
          } catch (error) {
            run.error = error instanceof Error ? error.message : String(error);
          }
          await world.close();
        }
      }
      await past.close();
      const good = runs.filter(({ error }) => error === undefined);
      return {
        runs,
        comparison: good.length < 2 ? undefined : await compareRuns(good.map(({ journal, branch }) => ({ from: journal, group: branch })), { metrics }),
      };
    },
  };
}
