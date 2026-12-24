# ADR 011 — What becomes a stimulus, and when attention skips the model

- **Status**: Accepted
- **Date**: 2026-12-24
- **Supersedes**: —
- **Related**: RM-007, RM-014, AUD-011, AUD-012, AUD-014

## Context

The perception layer is the most distinctive part of WorldSim. Two of its core promises do not hold:

- Every action is published as `speech` on the `sound` channel. In probe 3, `observe`, `perceive`, `finish` and `interact` were all rendered to a neighbour as `A says: "…"`. Thoughts are audible.
- `docs/perception.md` says that when nothing passes the attention threshold "the agent is not even prompted". `AttentionPolicy` says the engine should not call the model in that case. The engine calls it anyway; only a separate idle rule (no goals, energy at most 30, nothing perceived, no active need) skips the call.

## Options

1. **Correct the docs only.**
2. **Map action types to stimuli, and gate on attention.**
3. **Let the model decide what is observable.** Flexible, costs tokens and is hard to test.

## Decision

Option 2, with a table that scenarios can override:

| Action | Stimulus |
|---|---|
| `speak` | `speech` on `sound` |
| `interact` | `action` on `sight`, describing the act and not the reasoning |
| `tool_call` | none by default; a tool may declare one |
| `observe`, `perceive`, `finish` | none |

If no percept is attended, no need is active and no scheduled plan is due, the agent emits a passive `perceive` with no model call. Agents with goals still get a periodic turn to act on their own initiative, with a configurable interval. Its default is chosen from measurements on the evaluation scenarios, as part of RM-014, and recorded with the data behind it. An explicit `senses: []` means the agent perceives nothing.

## Consequences

- Fewer model calls in quiet worlds, and the skipped share becomes a metric worth publishing.
- Metrics computed on speech change, because silent actions stop counting as speech.
- Agents could become too passive. The measurements for the default interval must cover this, not only the saving.

## Done when

- A test per action type checks who perceives it and through which channel.
- With no attended percepts, a mock model records zero calls.
