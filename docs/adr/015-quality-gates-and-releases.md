# ADR 015 — Quality gates and release process

- **Status**: Accepted
- **Date**: 2026-12-24
- **Supersedes**: —
- **Related**: RM-001, RM-002, RM-015, RM-017, AUD-004, AUD-040, AUD-041, AUD-042, AUD-043

## Context

The published package fails on `import` after a plain `npm install`, in 1.4.5 and 1.5.0, and nothing caught it. The only workflow builds the docs. `npm run lint` has no configuration to load. Integration tests skip when a service is missing, so a run without any service passes. Tags and changelog do not match the published versions.

## Options

1. **A local checklist.** What exists today through `prepublishOnly`.
2. **CI on pull requests, and releases from a tag.**
3. **A fully automated release pipeline.** More setup than the project needs now.

## Decision

Option 2. Every pull request runs typecheck (including tests and scripts), lint, unit tests, build, docs build with dead-link checking, and a smoke test that installs the packed tarball in an empty folder and imports every export. Services run in a separate job that fails if one is missing. A release starts from a `vX.Y.Z` tag that must match `package.json` and a changelog entry.

## Consequences

- Pull requests take a few minutes longer.
- Publishing from CI needs an npm credential, which the maintainer has to set up.

## Done when

- A pull request that breaks the clean-install import cannot be merged.
