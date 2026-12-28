import { defineConfig } from "vitest/config";

// The shipped adapters against real databases. A database that is missing fails the run.
export default defineConfig({
  test: {
    include: ["tests/integration/stores/**/*.stores.test.ts"],
    // The suites empty the databases they share.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
