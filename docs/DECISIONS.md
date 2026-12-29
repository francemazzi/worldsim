# Decision register

The one place to look up what is decided, what is proposed and what is still open. How it works: [ADR 005](./adr/005-decision-and-work-tracking.md). How to write an ADR: [guide](./adr/README.md).

*Last reviewed: 2026-12-25*

## Architecture decisions

| ADR | Title | Status | Roadmap |
|---|---|---|---|
| [001](./adr/001-federation-model.md) | Multi-world federation model | Accepted | RM-039 |
| 002 | Transport ordering guarantees | Reserved by ADR 001 | — |
| 003 | `globalAgentId` migration | Reserved by ADR 001 | — |
| 004 | Directory permission model | Reserved by ADR 001 | — |
| [005](./adr/005-decision-and-work-tracking.md) | Track decisions, audits and work in the repository | **Accepted** | — |
| [006](./adr/006-two-phase-tick-delivery.md) | Two-phase tick delivery | **Accepted** | RM-004 |
| [007](./adr/007-governance-before-commit.md) | Governance before an action takes effect | **Accepted** | RM-006 |
| [008](./adr/008-world-interventions.md) | World interventions as an API | **Accepted** | RM-005 |
| [009](./adr/009-reproducible-runs.md) | Reproducible runs | **Accepted** | RM-010 |
| [010](./adr/010-evidence-policy.md) | Evidence policy for published claims | **Accepted** | RM-008, RM-011 |
| [011](./adr/011-perception-semantics.md) | Stimulus mapping and attention gating | **Accepted** | RM-007, RM-014 |
| [012](./adr/012-prompt-locale.md) | Prompt language and locale packs | **Accepted** | RM-016 |
| [013](./adr/013-world-state-and-outcomes.md) | Code decides outcomes, the model decides intentions | **Accepted** | RM-030 |
| [014](./adr/014-memory-and-beliefs.md) | Agent memory and beliefs | **Accepted** | RM-031 |
| [015](./adr/015-quality-gates-and-releases.md) | Quality gates and releases | **Accepted** | RM-002, RM-017 |
| [016](./adr/016-trust-boundaries.md) | Trust boundaries | **Accepted** | RM-003 |
| [017](./adr/017-simulated-clock.md) | How long a tick lasts | **Accepted** | RM-063, RM-085 |
| [018](./adr/018-short-api.md) | A short API for running and comparing worlds | **Accepted** | RM-068 |
| [019](./adr/019-resuming-connected-worlds.md) | Resuming connected worlds together | **Accepted** | RM-069 |
| [020](./adr/020-hybrid-populations.md) | Populations that mix models and rules | **Accepted** | RM-070 |
| [021](./adr/021-one-package.md) | One package with enforced boundaries | **Accepted** | RM-071 |
| [022](./adr/022-studio-areas.md) | Studio in a few areas around the running world | Proposed | RM-079, RM-081 |

Proposed means written up with a recommendation and waiting for the maintainer.

## Small decisions

| ID | Date | Decision | Source |
|---|---|---|---|
| D-001 | before 2026-12 | Repository docs are in English; scenario content may use any language | `CONTRIBUTING.md` |
| D-002 | before 2026-12 | Perception is opt-in and legacy routing stays the default | [Perception](./perception.md) |
| D-003 | before 2026-12 | Unroutable legacy messages are broadcast unless configured otherwise | Changelog, 1.5.0 |
| D-004 | 2026-12-24 | Two-phase delivery ships as the default in 2.0, not behind a flag in 1.x (was OQ-003) | [ADR 006](./adr/006-two-phase-tick-delivery.md) |
| D-005 | 2026-12-24 | From 2.0, governance blocks by default when a world has a control agent; observing only is a configuration choice | [ADR 007](./adr/007-governance-before-commit.md) |
| D-006 | 2026-12-24 | From 2.0, prompts default to English and Italian is selected with `locale: "it"` (was OQ-004) | [ADR 012](./adr/012-prompt-locale.md) |
| D-007 | 2026-12-24 | Agents with goals act without stimuli at a configurable interval; the default comes from measurements, not from a guess | [ADR 011](./adr/011-perception-semantics.md) |
| D-008 | 2026-12-24 | Audits and competitor reviews are published on the docs site; security findings are described by class and impact only until they are fixed (was OQ-002) | Maintainer, with the [first audit](./audits/2026-12-audit.md) |
| D-009 | 2026-12-24 | Checkpoints, replay, forks, branch comparison, branches in Studio and the irrigation demo ship in 2.0 | Issues [54](https://github.com/francemazzi/worldsim/issues/54), [55](https://github.com/francemazzi/worldsim/issues/55), [56](https://github.com/francemazzi/worldsim/issues/56), [57](https://github.com/francemazzi/worldsim/issues/57), [61](https://github.com/francemazzi/worldsim/issues/61), [63](https://github.com/francemazzi/worldsim/issues/63) |
| D-010 | 2026-12-25 | Vulnerabilities are reported through GitHub private vulnerability reporting (was OQ-006) | [`SECURITY.md`](https://github.com/francemazzi/worldsim/blob/main/SECURITY.md), [ADR 016](./adr/016-trust-boundaries.md) |
| D-011 | 2026-12-26 | Private messages (SMS, calls, messages from other worlds, direct messages) wait for their recipient from 1.7; speech delivery still changes in 2.0 | [ADR 006](./adr/006-two-phase-tick-delivery.md) |
| D-012 | 2026-12-26 | 1.7 ships `enforce` as an option and keeps `observe` as the default. Verdicts stay `approved`, with `undecided` and `not_evaluated` added; the rename to `allowed` waits for 2.0, where it was made | [ADR 007](./adr/007-governance-before-commit.md), [issue 18](https://github.com/francemazzi/worldsim/issues/18) |
| D-013 | 2026-12-28 | ADR 009, 013, 014 and 017 are accepted as recommended. The maintainer asked the coding agent to choose on their behalf; each can still be superseded | Maintainer, by delegation |
| D-014 | 2026-12-28 | What does not break existing worlds ships in 1.9: the simulated clock, the run journal, the economy plugin and beliefs. What depends on two-phase delivery waits for 2.0, as D-004 and D-009 say | Issues [29](https://github.com/francemazzi/worldsim/issues/29), [51](https://github.com/francemazzi/worldsim/issues/51), [66](https://github.com/francemazzi/worldsim/issues/66), [50](https://github.com/francemazzi/worldsim/issues/50) |
| D-015 | 2026-12-28 | The cross-vendor chart stays, with a note that its shock was not applied and no conclusion, until it is run again (was OQ-005). No experiment with a paid model starts before the maintainer sets a budget | Issues [64](https://github.com/francemazzi/worldsim/issues/64), [10](https://github.com/francemazzi/worldsim/issues/10) |
| D-016 | 2026-12-28 | A run is resumed, repeated or forked by running it again from its start with recorded answers. There is no saved state: plugins need no code to save themselves, and a wrong repetition is found instead of loaded. The price is that resuming takes longer as the run grows (OQ-009). Chosen by the coding agent, as in D-013 | [ADR 009](./adr/009-reproducible-runs.md), issues [54](https://github.com/francemazzi/worldsim/issues/54), [55](https://github.com/francemazzi/worldsim/issues/55), [56](https://github.com/francemazzi/worldsim/issues/56) |
| D-017 | 2026-12-28 | ADR 018 is accepted: `run(n)` means n more ticks, and the seed does not cover what a model answers. The maintainer asked the coding agent to choose on their behalf | Issue [67](https://github.com/francemazzi/worldsim/issues/67) |
| D-018 | 2026-12-28 | ADR 019 is accepted: connected worlds find their common point from their journals, and messages leave at the end of a tick. The maintainer asked the coding agent to choose on their behalf | Issue [70](https://github.com/francemazzi/worldsim/issues/70) |
| D-019 | 2026-12-28 | ADR 020 is accepted: a function can decide in place of the model of a person, and a person can get a stronger model for some ticks within a limit of the world. No claim that such a population behaves like one on models only. The maintainer asked the coding agent to choose on their behalf | Issue [65](https://github.com/francemazzi/worldsim/issues/65) |
| D-020 | 2026-12-28 | ADR 021 is accepted: WorldSim stays one package, lint keeps domains and Studio out of the core, and the PDF reader is optional from 2.0. The maintainer asked the coding agent to choose on their behalf | Issue [69](https://github.com/francemazzi/worldsim/issues/69) |
| D-021 | 2026-12-28 | The balanced emergence study runs on two models of different vendors on a local computer, at no cost, and its chart is published next to the old one. This follows D-015: paid models still need a budget. The maintainer then asked to put it in the README too | Issues [64](https://github.com/francemazzi/worldsim/issues/64), [10](https://github.com/francemazzi/worldsim/issues/10) |
| D-022 | 2026-12-29 | Studio is in English only, with the text that it writes about a run: the reasons of the archetypes and the narrative. Agents keep the language of their prompts, which ADR 012 decides (was OQ-011) | Maintainer |
| D-023 | 2026-12-29 | The coding agent, not a person, judges the sample of sentences in the rumour study, and the study says so. Issue 62 had asked for a human review | Maintainer, [issue 62](https://github.com/francemazzi/worldsim/issues/62) |
| D-024 | 2026-12-29 | From 2.0 the engine refuses a database store without a scope, and does not give it the scope of its world: data saved before would disappear without an error, and other readers of the same store would look in another place (was OQ-008) | Maintainer |
| D-025 | 2026-12-30 | Rates per hour for needs (`changePerHour`) and sleep hours as times of day come in a 2.x version, as new names beside the old ones, which keep working. ADR 017 had them in 2.0 in place of the old names. Version 2.0.0 keeps `decayPerTick`, `regenPerTick` and `sleepCycle` | Maintainer, [ADR 017](./adr/017-simulated-clock.md) |

## Open questions

| ID | Question | Why it matters | Blocks |
|---|---|---|---|
| OQ-001 | Is WorldSim mainly a developer library, a research instrument, or the base of a vertical product? | Orders everything after the P0 work | Order of Later items |
| OQ-007 | Which real dataset and partner could support an agri-food pilot? | Without data the vertical is a demo | RM-050 |
| OQ-009 | Do long runs need a saved state, to resume without repeating everything before? | A replay makes no calls but repeats the work of the engine. It would need plugins to save and load themselves | RM-037 |
| OQ-010 | Should Studio keep one page for each feature, or be organised in a few areas around the running world? | Every new view has to find its place in it. The answer depends on who Studio is for (OQ-001) and needs an ADR. On 2026-12-29 the maintainer chose the areas, in two steps. [ADR 022](./adr/022-studio-areas.md) proposes which ones, and this question closes when it is accepted | RM-081 |
| OQ-012 | Should the reasons that go both to an agent and to the event log follow the language of the world? | In an Italian world the agent reads a few English sentences: why an action was rejected in code, why an answer could not be read, why a tool failed. Two texts would keep the log in one language | RM-016 |

## Known divergences

Places where an accepted decision disagrees with the code, a GitHub issue or another record here.

| Decision | What disagrees | Track |
|---|---|---|
| ADR 001: inbound messages are drained *before* `MessageBus.newTick` | Drained just after `newTick`, which is needed for them to survive it. The ADR text looks wrong, not the code | Clarify in the next federation ADR |

## Maintenance

- Change a status here in the same pull request that changes the ADR.
- When a question is answered, move it to small decisions or to an ADR and remove it from the open list.
- Review the page at each release.
