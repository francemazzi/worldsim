# ADR 010 — Evidence policy for published claims

- **Status**: Accepted
- **Date**: 2026-12-24
- **Supersedes**: —
- **Related**: RM-008, RM-011, RM-012, RM-013, AUD-005, AUD-006, AUD-007, AUD-009, [issue #10](https://github.com/francemazzi/worldsim/issues/10)

## Context

Several public statements have no working evidence. "1000+ agents" rests on a benchmark that makes zero model calls. The cross-vendor chart describes a resource shock that was never delivered, comes from one run per condition and assigns models by role. `causalCoherence` reports 1.0 even when no agent ever links a reply. Reviews of the field report the same problems elsewhere (see the [landscape review](../research/landscape-2026-12.md)).

## Options

1. **Case-by-case judgement.** What produced the current state.
2. **A short policy checked in review.**
3. **A full preregistration process.** Right for papers, heavy for a library.

## Decision

Option 2:

- A number or chart in the README or docs links to the command, commit, configuration and raw data that produced it.
- A scale claim states agents, ticks, model, hardware and whether the model was real or mocked.
- A comparison between models or conditions uses repeated runs with intervals, balanced role assignment and a control without the intervention. Otherwise it is labelled an illustration and draws no conclusion.
- A metric has a written definition and a test on hand-made cases, including one where it must be low.
- Results are not described as predictions about real people without a comparison to real data.

## Consequences

- Some README content has to be corrected or removed until it is measured again (OQ-005).
- Real-model evaluations cost money, so they run on demand and not on every pull request.

## Done when

- Every quantitative claim in README and docs links to its evidence or is gone.
