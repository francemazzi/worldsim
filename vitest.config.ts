import { defineConfig } from "vitest/config";

export default defineConfig({
  // The evaluation runner imports the package by name. Test it on the sources, not on a build.
  resolve: {
    alias: [{ find: /^worldsim$/, replacement: new URL("./src/index.ts", import.meta.url).pathname }],
  },
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/integration/**"],
    // Some tests start other processes, which take more than 10 s on a busy computer.
    testTimeout: 30_000,
  },
});
