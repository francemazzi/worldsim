/** Whose data a store holds: a world, or one run of it. */
export interface StoreScope {
  worldId: string;
  /** Set it to keep repeated runs of the same world apart. Without it they share their data. */
  runId?: string | undefined;
}

/** Data saved without a scope. */
export interface UnscopedData {
  agentId: string;
  records: number;
}

/** A store of a database that several worlds may use. */
export interface ScopedStore {
  /** Undefined when the store reads and writes data that belong to no world in particular. */
  readonly scope: StoreScope | undefined;
}
