import { isDeepStrictEqual } from "node:util";
import type { Relationship } from "../types/GraphTypes.js";

export interface GraphSnapshot {
  tick: number;
  relationships: Relationship[];
}

/** The relationships over time, kept as what changed from one snapshot to the next. */
export class GraphHistory {
  private readonly steps: { tick: number; changed: Map<string, Relationship>; removed: string[] }[] = [];
  private readonly latest = new Map<string, Relationship>();

  /** Snapshots are added in order. A tick already there is not added again. */
  add(tick: number, relationships: readonly Relationship[]): void {
    if (this.steps.length > 0 && this.steps.at(-1)!.tick >= tick) return;
    const gone = new Set(this.latest.keys());
    const changed = new Map<string, Relationship>();
    for (const relationship of relationships) {
      const key = keyOf(relationship);
      gone.delete(key);
      const known = this.latest.get(key);
      if (known && isDeepStrictEqual(known, relationship)) continue;
      const copy = { ...relationship };
      this.latest.set(key, copy);
      changed.set(key, copy);
    }
    for (const key of gone) this.latest.delete(key);
    this.steps.push({ tick, changed, removed: [...gone] });
  }

  get firstTick(): number | undefined {
    return this.steps[0]?.tick;
  }

  get lastTick(): number | undefined {
    return this.steps.at(-1)?.tick;
  }

  /** The last snapshot taken up to `tick`. Undefined before the first one. */
  at(tick: number): GraphSnapshot | undefined {
    let found: GraphSnapshot | undefined;
    for (const snapshot of this.snapshots(tick)) found = snapshot;
    return found;
  }

  /** Every snapshot in order, built one at a time. */
  *snapshots(upTo = Infinity): Generator<GraphSnapshot> {
    const current = new Map<string, Relationship>();
    for (const { tick, changed, removed } of this.steps) {
      if (tick > upTo) return;
      for (const key of removed) current.delete(key);
      for (const [key, relationship] of changed) current.set(key, relationship);
      yield { tick, relationships: [...current.values()] };
    }
  }
}

function keyOf({ from, to, type }: Relationship): string {
  return JSON.stringify([from, to, type]);
}
