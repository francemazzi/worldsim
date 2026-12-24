# ADR 008 — Make world interventions a first-class API

- **Status**: Accepted
- **Date**: 2026-12-24
- **Supersedes**: —
- **Related**: RM-005, RM-033, AUD-002, AUD-008

## Context

The product answers "how does a community react to a new rule or event?", yet nothing in the engine can introduce one during a run. Rules load once at bootstrap. The evaluation runner, the scenario loader and the cross-vendor harness each implement `trigger` separately, and all three only log it or annotate the report. In probe 6, no prompt contained the announcement or the new rule.

## Options

1. **Fix each runner by broadcasting a message.** Quick, but rules still cannot change and three implementations stay.
2. **An engine API plus a declarative schedule.** `engine.intervene(...)` and `scenario.interventions[]` share one implementation.
3. **Leave it to plugins.** Flexible, but every scenario author has to solve it again.

## Decision

Option 2. An intervention has an ID, a tick, an audience and one or more effects: announce, add or remove rules, change a resource or price, add or remove an agent or entity. It is applied at the start of its tick and written to the event log with who or what caused it. The existing `trigger` field maps onto it. An announcement travels as a message or stimulus, so who hears it, and when, follows the world's own rules.

## Consequences

- Counterfactual runs (RM-033) become "same run, different interventions".
- A run manifest (ADR 009) must include the interventions.
- Scenarios with a trigger will behave differently from today, because today the trigger does nothing.

## Done when

- One mock-LLM test per runner shows the announcement and the rule in the prompts of the intended audience, from the intended tick and not before.
