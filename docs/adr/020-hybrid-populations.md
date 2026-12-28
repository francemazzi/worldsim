# ADR 020 — Populations that mix models and rules

- **Status**: Accepted
- **Date**: 2026-12-28
- **Supersedes**: —
- **Related**: [issue 65](https://github.com/francemazzi/worldsim/issues/65), RM-070, [ADR 006](./006-two-phase-tick-delivery.md), [ADR 009](./009-reproducible-runs.md)

## Context

A model for every inhabitant limits how large a world can be. A light model (`llmTier: "light"`) is cheaper and still makes one call per decision. Most people of a large world do ordinary things that a rule can decide.

If rules had a way of their own into the world, they could see or do what others cannot, and a mixed run would say nothing about the people in it.

## Options

1. **A new kind of agent**, next to `PersonAgent`. Simple to read, but perception, governance, tools, memory and relationships would exist twice, and changing kind would mean moving a person from one to the other.
2. **A fake model** given through `adapterFactory`. Works today, but the rule must read a prompt written for a model, and the calls count as model calls.
3. **A function in place of the model**, inside `PersonAgent`. It receives facts instead of a prompt and gives back what a model would answer. Everything before and after stays the same code.

For promotions, who gets one when many ask in the same tick can depend on who asks first, which depends on how fast models answer, or on the order in which agents act.

## Decision

**Accepted 2026-12-28.** The maintainer asked the coding agent to choose on their behalf ([D-019](../DECISIONS.md)).

Option 3, with these rules:

- `AgentConfig.policy` is a function from a `TurnView` to a decision. The view is a copy of what the prompt would say, without memories. The decision goes through the same parser, governance, tools and delivery as the answer of a model.
- A policy is synchronous and depends only on its view and on `worldRandom()`. It is code, like a plugin: a replay runs it again, and the journal records what it did.
- A policy decides at every tick by default, because it costs nothing. An agent that follows one spends no tokens, so its budget does not stop it.
- `AgentConfig.promotion` gives an agent a stronger model for a declared number of ticks, with a reason. It is the same agent, so there is nothing to move: state, beliefs, memories and relationships stay.
- `WorldConfig.promotions.maxAtOnce` is required as soon as one agent can be promoted, because promotions cost money. Requests of the same tick are served in the order in which agents act: priority, then the seed.
- **We do not claim that a hybrid population behaves like one where everybody uses a model.** Whoever publishes a hybrid run says which part follows rules, and which ones.

## Consequences

- A tick in which someone asks for a promotion has one more moment in which all agents wait for each other, as when a tool changes the world.
- The rules are assumptions of the author of the world, and they decide most of what a large world does.
- Policies are functions, so a scenario file in JSON cannot contain one.
- An agent on rules keeps saving its actions as memories, for when it is promoted.

## Done when

- Agents on rules make no model calls, and perception and governance tests pass for them.
- A promotion starts on its condition, is logged, ends as configured and never exceeds its limits, whatever the speed of the models.
- A hybrid run can be repeated from its journal.
- Runs of 500, 1,000 and 5,000 agents on a mock model are published with their limits.
