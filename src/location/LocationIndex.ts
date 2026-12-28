import type { GeoLocation } from "../types/LocationTypes.js";

export interface NearbyResult {
  agentId: string;
  distance: number;
}

const EARTH_RADIUS_KM = 6371;
const KM_PER_DEG = (Math.PI * EARTH_RADIUS_KM) / 180;
/** Widens the searched area by a hair, so rounding never hides an agent on its border. */
const MARGIN = 1 + 1e-9;

/**
 * Spatial index for agent locations.
 *
 * A grid narrows the candidates and the Haversine distance decides. Cells lie
 * in rows of latitude, and every cell of a row spans the same longitude, so an
 * agent and a search always agree on the cell of a point.
 */
export class LocationIndex {
  private locations: Map<string, GeoLocation> = new Map();
  /** Agent ids by row, then by column. */
  private rows: Map<number, Map<number, Set<string>>> = new Map();
  private cellSizeKm: number;
  private _membershipVersion = 0;

  /** @param cellSizeKm Smaller cells give fewer candidates but more cells to visit. */
  constructor(cellSizeKm = 10) {
    this.cellSizeKm = cellSizeKm;
  }

  /** Changes when an agent enters or leaves the index, not when it moves. */
  get membershipVersion(): number {
    return this._membershipVersion;
  }

  /** Rebuilds the grid. Works best close to the radius of the usual searches. */
  setCellSize(cellSizeKm: number): void {
    if (cellSizeKm === this.cellSizeKm) return;
    this.cellSizeKm = cellSizeKm;
    this.rows.clear();
    for (const [agentId, location] of this.locations) this.enter(agentId, location);
  }

  update(agentId: string, location: GeoLocation): void {
    const old = this.locations.get(agentId);
    this.locations.set(agentId, location);
    if (!old) {
      this._membershipVersion += 1;
    } else {
      const [oldRow, oldColumn] = this.cellOf(old);
      const [row, column] = this.cellOf(location);
      if (row === oldRow && column === oldColumn) return;
      this.leave(agentId, old);
    }
    this.enter(agentId, location);
  }

  remove(agentId: string): void {
    const old = this.locations.get(agentId);
    if (!old) return;
    this.leave(agentId, old);
    this.locations.delete(agentId);
    this._membershipVersion += 1;
  }

  getLocation(agentId: string): GeoLocation | undefined {
    return this.locations.get(agentId);
  }

  /**
   * Finds agents within the given radius (km) of the specified agent.
   * Uses grid to narrow candidates, then Haversine for exact filtering.
   * Returns results sorted by distance ascending.
   */
  findNearby(agentId: string, radiusKm: number): NearbyResult[] {
    const origin = this.locations.get(agentId);
    if (!origin) return [];
    return this.findNearbyPoint(origin, radiusKm).filter((result) => result.agentId !== agentId);
  }

  /**
   * Finds agents within the given radius of an arbitrary point.
   */
  findNearbyPoint(point: GeoLocation, radiusKm: number): NearbyResult[] {
    const results: NearbyResult[] = [];
    for (const agentId of this.candidates(point, radiusKm)) {
      const distance = distanceKm(point, this.locations.get(agentId)!);
      if (distance <= radiusKm) results.push({ agentId, distance });
    }
    return results.sort((a, b) => a.distance - b.distance);
  }

  /**
   * Agents that may be within the radius: every one that is, and some that are
   * not. Cheaper than {@link findNearbyPoint} for a caller that checks the
   * distance itself.
   */
  candidates(point: GeoLocation, radiusKm: number): string[] {
    const found: string[] = [];
    const add = (ids: Set<string> | undefined): void => ids?.forEach((id) => found.push(id));
    const angle = (radiusKm * MARGIN) / EARTH_RADIUS_KM;
    const latitudeSpan = toDeg(angle);
    const firstRow = this.rowOf(point.latitude - latitudeSpan);
    const lastRow = this.rowOf(point.latitude + latitudeSpan);
    const longitudeSpan = longitudeReach(point.latitude, angle);

    const rows = lastRow - firstRow < this.rows.size
      ? range(firstRow, lastRow)
      : [...this.rows.keys()].filter((row) => row >= firstRow && row <= lastRow);
    for (const row of rows) {
      const cells = this.rows.get(row);
      if (!cells) continue;
      const columnOf = this.columnsOf(row);
      // The second and third ranges are the first one seen across the 180th meridian.
      const spans = longitudeSpan >= 180 ? [[-Infinity, Infinity]] : [0, 360, -360].map((turn) => [
        columnOf(point.longitude + turn - longitudeSpan),
        columnOf(point.longitude + turn + longitudeSpan),
      ]);
      const [from, to] = spans[0]!;
      if (spans.length > 1 && to! - from! < cells.size) {
        for (const column of new Set(spans.flatMap(([first, last]) => range(first!, last!)))) {
          add(cells.get(column));
        }
      } else {
        for (const [column, ids] of cells) {
          if (spans.some(([first, last]) => column >= first! && column <= last!)) add(ids);
        }
      }
    }
    return found;
  }

  get size(): number {
    return this.locations.size;
  }

  clear(): void {
    this.locations.clear();
    this.rows.clear();
    this._membershipVersion += 1;
  }

  private enter(agentId: string, location: GeoLocation): void {
    const [row, column] = this.cellOf(location);
    let cells = this.rows.get(row);
    if (!cells) this.rows.set(row, cells = new Map());
    let ids = cells.get(column);
    if (!ids) cells.set(column, ids = new Set());
    ids.add(agentId);
  }

  private leave(agentId: string, location: GeoLocation): void {
    const [row, column] = this.cellOf(location);
    const cells = this.rows.get(row);
    const ids = cells?.get(column);
    if (!cells || !ids) return;
    ids.delete(agentId);
    if (ids.size === 0) cells.delete(column);
    if (cells.size === 0) this.rows.delete(row);
  }

  private cellOf(location: GeoLocation): [row: number, column: number] {
    const row = this.rowOf(location.latitude);
    return [row, this.columnsOf(row)(location.longitude)];
  }

  private rowOf(latitude: number): number {
    return Math.floor((latitude * KM_PER_DEG) / this.cellSizeKm);
  }

  private columnsOf(row: number): (longitude: number) => number {
    const middle = ((row + 0.5) * this.cellSizeKm) / KM_PER_DEG;
    const kmPerDegree = KM_PER_DEG * Math.max(Math.cos(toRad(middle)), 1e-6);
    return (longitude) => Math.floor((longitude * kmPerDegree) / this.cellSizeKm);
  }
}

/** The great-circle distance between two points, with the Haversine formula. */
export function distanceKm(a: GeoLocation, b: GeoLocation): number {
  const dLat = toRad(b.latitude - a.latitude);
  const dLon = toRad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

/** How many degrees of longitude a circle reaches on each side. 180 when it holds a pole. */
function longitudeReach(latitude: number, angle: number): number {
  const ratio = Math.sin(angle) / Math.cos(toRad(latitude));
  if (angle >= Math.PI / 2 || !(ratio < 1)) return 180;
  if (Math.abs(toRad(latitude)) + angle >= Math.PI / 2) return 180;
  return toDeg(Math.asin(ratio)) * MARGIN;
}

function range(first: number, last: number): number[] {
  return Array.from({ length: last - first + 1 }, (_, i) => first + i);
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}
