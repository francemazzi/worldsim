# ADR 019 — Resuming connected worlds together

- **Status**: Accepted
- **Date**: 2026-12-28
- **Supersedes**: the consequence "Determinism / replay" of [ADR 001](./001-federation-model.md). The rest of it stays
- **Related**: [issue 70](https://github.com/francemazzi/worldsim/issues/70), RM-069, [ADR 009](./009-reproducible-runs.md)

## Context

One world resumes from its journal, which also has the messages that came from other worlds (ADR 009). Connected worlds that resume one by one can disagree: a message that was on its way is lost, or a world remembers a message that its sender has not sent.

ADR 001 lets worlds tick at their own pace and rejects a shared clock, so there is no moment at which all of them are at rest.

## Options

1. **Stop all the worlds and save.** Easy to reason about. It brings back the global barrier that ADR 001 rejects, and a world that fails during the stop needs a protocol of its own.
2. **Snapshots with markers**, as in Chandy and Lamport. No stop, but it needs ordered channels, and Redis Pub/Sub does not give them.
3. **Work out the common point afterwards, from the journals.** Each world already writes every tick. What is missing is the messages that left.

## Decision

**Accepted 2026-12-28.** The maintainer asked the coding agent to choose on their behalf ([D-018](../DECISIONS.md)).

Option 3.

- **Messages leave when their tick is over and written.** What a world has received is therefore always in the journal of its sender, and no world ever has to go back.
- The journal has a `departure` for each message, with an ID that is the same if the tick is repeated.
- `planFederationResume(runs)` takes the last complete tick of each world. Messages with a departure and no arrival are in transit, and are delivered in the first new tick. It only reads, so there is no partial checkpoint to adopt.
- Worlds that resume from a plan wait for each other before anything new happens. If one has another plan, or none, they refuse to start.

## Guarantees

For worlds that all keep a full journal:

- a message between them has one effect, also if the transport repeats it, loses it at the interruption, or if they are interrupted again. A world remembers the last 10,000 messages to recognise copies;
- a message that the transport loses *without* an interruption is not found until the next resume. While they run, delivery is still what the transport gives;
- the order of messages from different worlds is not guaranteed, as before;
- repeating several connected worlds from zero is still not possible: each one repeats alone, with its recorded arrivals.

## Consequences

- A message leaves at the end of the tick instead of during it. Worlds are asynchronous, so a receiver sees at most a small delay.
- A tick that fails sends nothing. Before, half of its messages could have left.
- `send_cross_world_message` changes the simulated world. It was declared `external`, which made a run that used it impossible to repeat.
- A message refused because the queue of the receiver was full has no arrival, so it is delivered at the next resume.

## Done when

`tests/federation/coordinatedCheckpoint.test.ts` passes: one delivery after two interruptions, one effect with a transport that repeats, nothing from a tick that did not end, and different boundaries refused. A resume over a real Redis passes in CI.
