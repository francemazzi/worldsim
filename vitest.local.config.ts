import { defineConfig } from "vitest/config";

// Tests against a model that runs on this computer. Neither `npm test` nor CI runs them.
export default defineConfig({
  test: {
    include: ["tests/integration/local/**/*.local.test.ts"],
    globalSetup: ["tests/integration/local/requireOllama.ts"],
    fileParallelism: false,
    // Some reporters hide what a passed test prints, and the world tests print their results.
    reporters: ["default"],
    testTimeout: 1_200_000,
    hookTimeout: 120_000,
  },
});
