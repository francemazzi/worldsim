# ADR 014 — Agent memory and beliefs

- **Status**: Accepted
- **Date**: 2026-12-24
- **Supersedes**: —
- **Related**: RM-018, RM-031, AUD-016, AUD-017, AUD-018

## Context

Agents store their own actions but not what they heard. Retrieval is driven by mood, energy and goals instead of the current situation. The model reports its own state without checks (probe 7 stored energy 9999). Trust rises with any contact and falls only with time, whatever was said. `beliefs` exists in the state as an untyped map that nothing updates. A rumour scenario therefore cannot show who believes what, or why they changed their mind.

## Options

1. **Better retrieval only.** Recency, importance and relevance, as in Generative Agents.
2. **Explicit beliefs.** Each belief has a proposition, a confidence, sources and a history. Evidence updates it through a coded rule; the model proposes the evidence and its strength.
3. **Beliefs as free text inside memory.** Cheap, and not measurable.

## Decision

**Accepted 2026-12-28.** The maintainer asked the coding agent to choose on their behalf ([D-013](../DECISIONS.md)). Beliefs are added next to the untyped `beliefs` map, which keeps working in 1.x.

Option 1 first, storing percepts as well as actions, then option 2 on top. Confidence changes only through the update rule and depends on trust in the source. Trust can go down when a source proves wrong. Consolidation runs on simulated time instead of wall-clock days.

As built in [issue 50](https://github.com/francemazzi/worldsim/issues/50), the model proposes the evidence but not its strength, which comes from the kind of evidence and the trust in the speaker. A model that reports its own strength would bring back the unchecked state described in the context. The [rule](../plugins.md#how-confidence-is-computed) can be replaced.

## Consequences

- Belief curves become a direct output of rumour and policy scenarios.
- More memory per agent, so retrieval limits matter more.
- The update rule is a modelling assumption: it must be documented and replaceable.

## Done when

- For any belief, the engine can list the evidence that led to its current confidence.
