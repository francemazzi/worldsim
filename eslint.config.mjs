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
    // The engine and what it is made of (ADR 021). They work without anything on the list.
    files: ["src/**/*.ts"],
    ignores: ["src/index.ts", "src/{api,cli,economy,scenario,streaming,studio}/**", "src/plugins/built-in/**"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", {
        patterns: [{
          regex: "/(api|cli|economy|scenario|streaming|studio)/|/built-in/(Asset|Beliefs|Economy|LifeSkills|Movement|Phone|RealWorldTools)Plugin",
          allowTypeImports: true,
          message: "The core must not depend on a domain, on Studio or on the command line (ADR 021).",
        }],
      }],
    },
  },
  {
    // The page of Studio is plain JavaScript: no compiler finds a function that does not exist.
    files: ["src/studio/ui/**/*.js"],
    languageOptions: {
      globals: Object.fromEntries([
        "Blob", "FileReader", "URL", "URLSearchParams", "addEventListener", "alert", "devicePixelRatio", "document", "fetch", "history",
        "innerHeight", "innerWidth", "location", "requestAnimationFrame", "sessionStorage", "setInterval", "setTimeout",
      ].map((name) => [name, "readonly"])),
    },
    rules: { "no-undef": "error" },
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
