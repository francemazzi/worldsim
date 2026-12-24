# ADR 007 — Evaluate governance before an action takes effect

- **Status**: Accepted
- **Date**: 2026-12-24
- **Supersedes**: —
- **Related**: RM-006, RM-020, AUD-003, AUD-033

## Context

Actions are published, stored in memory and applied while the agent runs. The `ControlAgent` evaluates them afterwards. A `blocked` verdict only adds a log event: in probe 2, blocked speech was heard by the other agent and stored in memory. The control agent can also ask to stop an agent, but its request is published after control events were applied and is deleted at the next tick: in probe 14, three stop requests led to zero stops. Unparseable verdicts count as approval. `PrivacyCompliancePlugin` has the same shape: it edits the record of an action that already happened.

The README describes this as "rule enforcement".

## Options

1. **Call it monitoring.** Keep the code, correct the docs. Cheap and honest, and drops a headline feature.
2. **Propose, evaluate, commit.** Agents return proposed actions, checks run, and only allowed actions are published, remembered and applied. Adds one evaluation step to each tick.
3. **Both, by configuration.** `observe` records verdicts, `enforce` gates the commit.

## Decision

Option 3, built on the pipeline of option 2: `propose → deterministic checks → LLM evaluation → commit or reject → record`. Deterministic rules run first and need no model. From version 2.0, `enforce` is the default in any world with a control agent; `observe` is available by configuration. In `enforce` mode an invalid or missing verdict is a rejection. The rejected agent is told why on its next tick. Until this lands, the docs should say "monitoring" (RM-008).

## Consequences

- Worlds that already have a control agent change behaviour in 2.0: blocked actions stop taking effect.
- Tool calls with side effects need a dry-run or must be evaluated before execution.
- Ticks in `enforce` mode take longer, because evaluation cannot overlap with the next tick.
- Events use one vocabulary: `allowed`, `warned`, `blocked`. Today the code says `approved` and the harness counts an `allowed` event nobody emits.

## Done when

- A blocked action is absent from other agents' prompts, from memory and from world state.
- A stop request from the control agent is applied before the next tick.
- A malformed verdict blocks in `enforce` mode, and a test covers it.
