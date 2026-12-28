import { describe, it, expect, beforeEach } from "vitest";
import { distanceKm, LocationIndex } from "../../src/location/LocationIndex.js";

describe("LocationIndex", () => {
  let index: LocationIndex;

  beforeEach(() => {
    index = new LocationIndex();
  });

  it("stores and retrieves locations", () => {
    index.update("a", { latitude: 45.0, longitude: 9.0 });
    const loc = index.getLocation("a");
    expect(loc).toEqual({ latitude: 45.0, longitude: 9.0 });
  });

  it("returns undefined for unknown agent", () => {
    expect(index.getLocation("unknown")).toBeUndefined();
  });

  it("removes locations", () => {
    index.update("a", { latitude: 45.0, longitude: 9.0 });
    index.remove("a");
    expect(index.getLocation("a")).toBeUndefined();
  });

  describe("findNearby", () => {
    it("returns empty for unknown agent", () => {
      expect(index.findNearby("unknown", 10)).toEqual([]);
    });

    it("finds agents within radius", () => {
      // Milan and nearby points
      index.update("milan", { latitude: 45.4642, longitude: 9.1900 });
      index.update("monza", { latitude: 45.5845, longitude: 9.2744 }); // ~15km
      index.update("rome", { latitude: 41.9028, longitude: 12.4964 }); // ~480km

      const nearby = index.findNearby("milan", 30);
      expect(nearby).toHaveLength(1);
      expect(nearby[0]!.agentId).toBe("monza");
      expect(nearby[0]!.distance).toBeGreaterThan(10);
      expect(nearby[0]!.distance).toBeLessThan(20);
    });

    it("returns results sorted by distance", () => {
      index.update("origin", { latitude: 0, longitude: 0 });
      index.update("far", { latitude: 2, longitude: 0 }); // ~222km
      index.update("near", { latitude: 0.5, longitude: 0 }); // ~55km
      index.update("mid", { latitude: 1, longitude: 0 }); // ~111km

      const results = index.findNearby("origin", 300);
      expect(results).toHaveLength(3);
      expect(results[0]!.agentId).toBe("near");
      expect(results[1]!.agentId).toBe("mid");
      expect(results[2]!.agentId).toBe("far");
    });

    it("excludes agents outside radius", () => {
      index.update("a", { latitude: 0, longitude: 0 });
      index.update("b", { latitude: 10, longitude: 0 }); // ~1111km

      const results = index.findNearby("a", 100);
      expect(results).toHaveLength(0);
    });
  });

  describe("findNearbyPoint", () => {
    it("finds agents near an arbitrary point", () => {
      index.update("a", { latitude: 45.0, longitude: 9.0 });
      index.update("b", { latitude: 46.0, longitude: 9.0 });

      const results = index.findNearbyPoint({ latitude: 45.1, longitude: 9.0 }, 20);
      expect(results).toHaveLength(1);
      expect(results[0]!.agentId).toBe("a");
    });
  });

  it("tracks size correctly", () => {
    expect(index.size).toBe(0);
    index.update("a", { latitude: 0, longitude: 0 });
    index.update("b", { latitude: 1, longitude: 1 });
    expect(index.size).toBe(2);
    index.remove("a");
    expect(index.size).toBe(1);
  });
});

describe("LocationIndex against a full scan", () => {
  // Deterministic points; the seeds differ in latitude, density and cell size.
  const spread = (i: number, step: number) => ((i * step) % 1000) / 1000 - 0.5;

  it.each([
    { where: "the equator", latitude: 0, longitude: 0, degrees: 0.01 },
    { where: "a village", latitude: 45, longitude: 9, degrees: 0.01 },
    { where: "the 180th meridian", latitude: -17, longitude: 180, degrees: 0.02 },
    { where: "the far north", latitude: 78, longitude: 120, degrees: 3 },
    { where: "the pole", latitude: 89.9, longitude: 0, degrees: 0.2 },
    { where: "two continents", latitude: 20, longitude: 40, degrees: 60 },
  ])("finds the same agents around $where", ({ latitude, longitude, degrees }) => {
    const wrap = (value: number) => ((value + 540) % 360) - 180;
    const points = Array.from({ length: 300 }, (_, i) => ({
      latitude: Math.max(-90, Math.min(90, latitude + spread(i, 617) * degrees)),
      longitude: wrap(longitude + spread(i, 389) * degrees * (latitude > 80 ? 1800 : 1)),
    }));
    let found = 0;
    for (const cellSizeKm of [0.05, 1, 10]) {
      const index = new LocationIndex(cellSizeKm);
      points.forEach((point, i) => index.update(`a${i}`, point));
      for (const radiusKm of [0.05, 0.5, 5, 100, 2000]) {
        for (const origin of points.slice(0, 20)) {
          const expected = points
            .map((point, i) => ({ id: `a${i}`, distance: distanceKm(origin, point) }))
            .filter(({ distance }) => distance <= radiusKm);
          const actual = index.findNearbyPoint(origin, radiusKm);
          expect(actual.map((r) => r.agentId).sort()).toEqual(expected.map((r) => r.id).sort());
          found += actual.length;
        }
      }
    }
    expect(found).toBeGreaterThan(300);
  });

  it("follows agents across cells and a change of cell size", () => {
    const index = new LocationIndex(0.05);
    const cell = 0.05 / 111.19;
    for (let step = 0; step < 50; step++) {
      const here = { latitude: 45 + step * cell * 0.5, longitude: 9 - step * cell * 0.5 };
      index.update("walker", here);
      if (step === 25) index.setCellSize(0.2);
      expect(index.findNearbyPoint(here, 0.001).map((r) => r.agentId)).toEqual(["walker"]);
      if (step > 0) {
        const before = { latitude: here.latitude - cell * 0.5, longitude: here.longitude + cell * 0.5 };
        expect(index.findNearbyPoint(before, 0.001)).toEqual([]);
      }
    }
    index.remove("walker");
    expect(index.findNearbyPoint({ latitude: 45, longitude: 9 }, 100)).toEqual([]);
  });
});
