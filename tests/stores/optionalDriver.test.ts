import { describe, expect, it } from "vitest";
import { loadOptionalDriver } from "../../src/stores/optionalDriver.js";

describe("loadOptionalDriver", () => {
  it("names the feature and the package to install when the driver is missing", () => {
    expect(() => loadOptionalDriver("missing-driver/sub-path", "ExampleStore")).toThrow(
      'ExampleStore needs the optional package "missing-driver". Install it with: npm install missing-driver',
    );
  });

  it("returns the driver when it is installed", () => {
    const { Pool } = loadOptionalDriver<typeof import("pg")>("pg", "ExampleStore");
    expect(Pool).toBeTypeOf("function");
  });
});
