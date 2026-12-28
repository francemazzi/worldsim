import tseslint from "@typescript-eslint/eslint-plugin";

export default [
  { ignores: ["**/dist/**", "docs/.vitepress/cache/**", "evaluation/results/**"] },
  ...tseslint.configs["flat/recommended"],
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
    },
  },
  {
    files: ["tests/**/*.ts"],
    rules: { "@typescript-eslint/no-explicit-any": "off" },
  },
  {
    files: ["tests/**/*.ts"],
    // The library has no in-memory version of these two. The contracts of the databases check them.
    ignores: ["tests/helpers/InMemoryVectorStore.ts", "tests/helpers/InMemoryPersistenceStore.ts"],
    rules: {
      "no-restricted-syntax": ["error", {
        selector: "TSClassImplements[expression.name=/Store$/]",
        message: "Test the store in src/stores, not a copy of it.",
      }],
    },
  },
];
