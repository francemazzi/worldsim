# Contributing to WorldSim

Thank you for your interest in contributing to WorldSim.

## Development Setup

```bash
git clone https://github.com/francemazzi/worldsim.git
cd worldsim
npm install
npm run build
```

## Running Tests

```bash
# Unit tests
npm test

# Keyless simulation against the build, with outbound network blocked
npm run build && npm run test:smoke

# Packed library installed in empty projects (requires the npm registry)
npm run build && npm run test:package

# Integration tests (requires LLM provider credentials)
npm run test:integration

# The same guarantees with a real model on this computer, through Ollama (localhost:11434 only)
npm run test:integration:local
OLLAMA_MODEL=qwen2.5:7b-instruct-q4_K_M npm run test:integration:local

# The shipped Redis, Neo4j and Postgres stores (requires Docker). Fails if a service is missing
npm run test:docker:up
npm run test:integration:stores
npm run test:docker:down
```

The local tests need the model (`llama3.1:8b` unless `OLLAMA_MODEL` says otherwise) and fail without it. They check who gets what and when, not the wording. When the model does not do what a test is about, the test fails as "Not conclusive": run it again. The world tests print a `RESULT` line with the share of invalid responses and missing verdicts.

The store tests empty their databases. They refuse a Postgres database without `test` in its name, and a Redis or Neo4j one that holds data and was not marked by an earlier run. A store must pass the contract of its kind in `tests/contracts/`: do not write a copy of it for the tests.

## Documentation

All Markdown files (`README`, `docs/`, `examples/*/README.md`, `evaluation/`) must be written in **English**.
Scenario runtime content (agent prompts, announcements in JSON) may use any language.

The documentation site is built with [VitePress](https://vitepress.dev/) and deployed to GitHub Pages at [https://francemazzi.github.io/worldsim/](https://francemazzi.github.io/worldsim/).

### Local preview

```bash
npm run docs:dev      # start dev server at http://localhost:5173/worldsim/
npm run docs:build    # production build (required before merging docs changes)
npm run docs:preview  # preview the production build locally
```

When you change files under `docs/`, run `npm run docs:build` to verify the site builds without errors before opening a PR. Dead links fail the build.

TypeScript code blocks are type-checked against the sources with `npm run docs:check`. Mark a block that is not meant to compile with `` ```ts no-check ``.

## Decisions, Roadmap and Audits

- [Roadmap](docs/ROADMAP.md): planned work, with the reason and the "done when" of each item. Update the status in your PR.
- [Decision register](docs/DECISIONS.md): what is decided, proposed or open.
- [ADR guide](docs/adr/README.md): when a change needs an Architecture Decision Record, and how to write one.
- [Audits](docs/audits/2026-12-audit.md): dated snapshots, not updated afterwards.

## Code Style

- TypeScript strict mode is enabled; do not weaken it.
- Run `npm run lint` and `npm run typecheck` before submitting. CI enforces both.
- Avoid unnecessary comments. Let types and names speak.

## Continuous Integration

Every pull request runs [`ci.yml`](.github/workflows/ci.yml), without secrets: lint, type checks (sources, tests, examples and scripts), documentation snippets and site, then unit tests, build, the keyless simulation and a clean installation of the package on Node 22, 24 and 26. A separate job runs the stores against real databases. Tests that need model credentials do not run there.

## Pull Request Guidelines

- One concern per PR. Do not bundle unrelated changes.
- Every new feature must include tests.
- `npm run build` and `npm test` must pass before you open a PR.
- Fill in the PR template completely.

## Proposing New Evaluation Scenarios

We welcome new scenario ideas. See `evaluation/README.md` for the scenario format, then either:

1. Open an issue using the **Scenario Idea** template, or
2. Submit a PR adding your scenario YAML to `evaluation/scenarios/`.

## Reporting Bugs and Requesting Features

Use [GitHub Issues](../../issues) with the appropriate template:

- **Bug Report** -- for reproducible problems.
- **Feature Request** -- for enhancements and new capabilities.
- **Scenario Idea** -- for new evaluation scenarios.
