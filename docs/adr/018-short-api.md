# ADR 018 — A short API for running and comparing worlds

- **Status**: Accepted
- **Date**: 2026-12-28
- **Supersedes**: —
- **Related**: [issue 67](https://github.com/francemazzi/worldsim/issues/67), RM-068, [ADR 009](./009-reproducible-runs.md)

## Context

Running two futures and comparing them takes a scenario, two engines, a journal folder, a `replay` option and `compareRuns()`. Each part exists, and a new user must know all of them. `WorldEngine` runs up to `maxTicks` in one go, so "50 ticks, then a fork" needs `pause()` in a tick handler.

A name exported from the package is hard to take back, so its meaning has to be settled first: above all what `run(n)`, `seed` and `fork()` promise.

## Options

1. **Examples only.** Nothing new to maintain, but every user writes the same forty lines.
2. **New methods on `WorldEngine`.** One object, but `run(n)` next to `start()` and `maxTicks` gives two ways to drive the same loop.
3. **Two functions over the engine.** `createWorld` for a first try and `createExperiment` for studies. The engine does not change and stays reachable.

`run(n)` can mean *n more ticks* or *up to tick n*. The second makes `run(100)` after `run(50)` run 50 ticks, and does nothing when repeated.

## Decision

**Accepted 2026-12-28.** The maintainer asked the coding agent to choose on their behalf ([D-017](../DECISIONS.md)).

Option 3, with these meanings:

- `run(n)` runs **n more ticks**, without waiting between them;
- `seed` draws the population of a built-in scenario and the choices of the engine. It says nothing about what a model answers;
- `fork()` shares the past by repeating it from the journal ([ADR 009](./009-reproducible-runs.md)), so a world of this API always writes one, by default in a temporary folder;
- a change applies at the start of the next tick, through the interventions of [ADR 008](./008-world-interventions.md);
- a built-in scenario is a population and a place with made-up numbers. It is a start for users, not a model of a real community. For now there is one, `agricultural-community`.

## Consequences

- A first comparison is ten lines.
- `WorldEngine` stays the public API for everything else, and existing code does not change.
- Forking late in a long world repeats the past, which takes time but no calls (OQ-009).
- The people of a built-in scenario are part of what a seed promises. Changing them is a change for users, and goes in the changelog.
- Replicas after a fork share one past. They show how much the future varies from there, and nothing about other pasts.

## Done when

- The example of the guide runs in CI with a fake model.
- `createWorld` and the same world built with `WorldEngine` give the same events.
- Two calls to `run` are the same as one with the sum.
- Unknown scenarios and changes do not compile.
