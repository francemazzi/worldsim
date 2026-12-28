# ADR 013 — Code decides outcomes, the model decides intentions

- **Status**: Accepted
- **Date**: 2026-12-24
- **Supersedes**: —
- **Related**: RM-030, RM-032, AUD-019, AUD-020

## Context

Much of the world exists only in text. `LifeSkillsPlugin` answers with random or invented results and changes no state. `AssetPlugin` holds quantities, but there are no prices, trades or production, and a negative amount creates stock (probe 13). Without a consistent state, an economic shock cannot propagate.

Competitors split here. Concordia lets a language-model Game Master narrate outcomes. AgentSociety and Emergence World let code decide.

## Options

1. **Narrated outcomes.** Any action is possible. Outcomes are hard to test, and conservation is not guaranteed.
2. **Coded outcomes.** Typed actions change a typed state under explicit rules.
3. **Coded core with a narrated fallback.** Code handles what it knows; a model may describe the rest but cannot change quantities.

## Decision

**Accepted 2026-12-28.** The maintainer asked the coding agent to choose on their behalf ([D-013](../DECISIONS.md)). It starts with an optional economy plugin on top of finite resources ([issue 66](https://github.com/francemazzi/worldsim/issues/66)), so worlds that do not use it do not change.


Option 3. A `WorldState` holds entities, inventories and accounts. Modules register typed actions with preconditions and effects. Transfers conserve quantities, and the acting agent comes from the engine context, not from the model's arguments. Fictional tools are labelled as such.

## Consequences

- This is the base for the economy (RM-032) and for domain scenarios such as agri-food (RM-050).
- `LifeSkillsPlugin` is either rebuilt on `WorldState` or presented as flavour text.

## Done when

- A property test shows that no sequence of actions creates or destroys conserved quantities.
