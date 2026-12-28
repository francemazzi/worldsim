# ADR 009 — Reproducible runs through seeds, stable IDs and record/replay

- **Status**: Accepted
- **Date**: 2026-12-24
- **Supersedes**: —
- **Related**: RM-010, RM-033, RM-034, AUD-010

## Context

`docs/guide/ticks.md` calls the pipeline deterministic and the old roadmap promised deterministic replay. Today IDs come from `Date.now()` and `randomUUID()`, randomness is unseeded, delivery depends on latency (ADR 006) and there is no run manifest. Hosted models are not deterministic even at temperature 0, so seeds alone cannot reproduce a run.

## Options

1. **Seeds only.** Makes the engine deterministic, not the model.
2. **Record and replay model responses.** A replay is exact and costs nothing, but only for prompts already seen.
3. **Seeds, stable IDs and record/replay together.**

## Decision

**Accepted 2026-12-28.** The maintainer asked the coding agent to choose on their behalf ([D-013](../DECISIONS.md)). The engine records first: a run gets a `runId`, a manifest and an append-only journal in 1.x ([issue 51](https://github.com/francemazzi/worldsim/issues/51)). Seeds, checkpoints, replay and forks need two-phase delivery ([ADR 006](./006-two-phase-tick-delivery.md)) and ship in 2.0 (D-009). The journal format has a version number, and until 2.0 it may change between minor releases.

**How it was built** ([D-016](../DECISIONS.md)). A replay does not restore a state. It runs the world again from its start with the recorded answers, and compares prompts, tool results and states with the journal. Prompts are compared whole, not by their hash, so that the error can show what changed. The answers are in the run journal, not in a file of their own.

Option 3:

- one seeded generator per run, passed to plugins; no direct `Math.random`;
- IDs derived from world, tick, agent and counter;
- a recording adapter that stores prompt hash, response, model and parameters;
- three modes: `live`, `replay` (fail on an unseen prompt) and `branch` (replay up to tick *t*, then live);
- a manifest with library version, commit, scenario hash, models, seed and interventions.

## Consequences

- Promise replay of a recorded run, not identical results from a fresh one.
- Recordings can contain personal or confidential text. They are stored outside the repository and need a redaction option.
- Replay covers a single world, as ADR 001 already states for federation.

## Done when

- Replaying a recording twice yields the same event log, byte for byte, with no model calls.
- A changed prompt fails with the tick and agent where it diverged.
