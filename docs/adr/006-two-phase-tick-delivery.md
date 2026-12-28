# ADR 006 — Deliver messages through a two-phase tick

- **Status**: Accepted
- **Date**: 2026-12-24
- **Supersedes**: —
- **Related**: RM-004, AUD-001, AUD-023, AUD-010

## Context

In legacy mode, the default, `MessageBus.newTick` deletes the previous tick's messages and agents read only the current tick. All agents run in parallel, so with default settings nobody has spoken yet when an agent reads its inbox. In probe 1, 12 of 12 prompts contained no message from another agent. With sequential execution, later agents hear earlier ones, never the reverse. SMS and call notices use the same bus and are lost the same way.

Perception mode retains two ticks of stimuli, so there speech does arrive on the next tick.

## Options

1. **Keep same-tick delivery and document it.** No change, but conversations depend on array order and LLM latency.
2. **Two-phase tick.** During tick *t* every agent reads a frozen inbox of what was sent in *t − 1*, and writes go to *t + 1*. Order and latency stop mattering. Replies take one tick.
3. **Per-agent inbox with a read cursor.** Messages stay until read. Also handles agents that skip ticks, but needs limits on inbox size and age.

## Decision

Option 2 for delivery, with the cursor from option 3 for agents that were inactive. Use the same rule for messages, stimuli, SMS and calls. Multi-turn exchanges inside one tick remain possible only through an explicit conversation API.

**Note, 2026-12-26** ([D-011](../DECISIONS.md)): private messages (SMS, calls, messages from other worlds and direct messages) follow this rule from 1.7. They are delivered on the next tick and wait until the recipient has read them once, or until an optional expiry. Speech and stimuli still change in 2.0.

**Note, 2026-12-28**: built in [issue 48](https://github.com/francemazzi/worldsim/issues/48). Delivery alone was not enough: tools change the world during a turn. So changes also wait until every agent has finished thinking, and then happen one at a time in an order drawn from a seed. The conversation API for several turns inside one tick does not exist yet.

## Consequences

- Same inputs give the same prompts whatever the concurrency, which ADR 009 needs.
- Existing legacy runs change behaviour: agents start to hear each other. It ships as the default in version 2.0, not behind a flag in 1.x (this settles OQ-003).
- The "agents with pending messages run first" rule in `TickOrchestrator` starts to work.

## Done when

- A test shows that every agent receives the messages addressed to it exactly once, for concurrency 1 and 100 and for shuffled latencies.
