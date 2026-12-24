# ADR 012 — Prompt language and locale packs

- **Status**: Accepted
- **Date**: 2026-12-24
- **Supersedes**: —
- **Related**: RM-016, AUD-045

## Context

The docs are in English, but person and control prompts, tool descriptions and tool results are hard-coded in Italian, with an English section header here and there. An English scenario therefore runs on Italian instructions. This affects output language, comparisons between models and what contributors can review.

## Options

1. **Translate everything to English.** Simple, and changes every Italian scenario.
2. **Locale packs.** Prompts move into `en` and `it` dictionaries with typed keys, selected by `WorldConfig.locale`.
3. **Leave prompts to users.** Too much work for a first run.

## Decision

Option 2. From version 2.0, worlds default to `en`; the Italian scenarios in this repository set `it` explicitly. Prompts get a version string that is stored in the run manifest (ADR 009).

## Consequences

- Changing the default is a breaking change for users who rely on Italian output: they set `locale: "it"` when they move to 2.0 (this settles OQ-004).
- Keyword rules, such as the ones that satisfy needs, move into the packs as well.

## Done when

- With `locale: "en"`, no Italian text reaches the model, checked by a snapshot test.
