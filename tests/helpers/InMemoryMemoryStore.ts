import { InMemoryMemoryStore as ShippedStore } from "../../src/stores/InMemoryMemoryStore.js";
import type { MemoryEntry } from "../../src/types/MemoryTypes.js";

export class InMemoryMemoryStore extends ShippedStore {
  getAll(): MemoryEntry[] {
    return [...this["entries"]];
  }
}
