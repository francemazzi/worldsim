# ADR 022 — Studio in a few areas around the running world

- **Status**: Proposed
- **Date**: 2026-12-29
- **Supersedes**: —
- **Related**: OQ-010, OQ-001, RM-079, RM-081, RM-040, RM-078

## Context

The menu of Studio has one entry for each feature: Dashboard, Agents, Event Log, Perception, Relationships, Scenarios, Report, World Runs, Conversations, Semantic Search and Store Setup. They are 11, all at the same level, and the three views of RM-040 would make them 14. Every new view has to find its place, and the menu does not say which page answers which question.

We looked at the `community-demo` scenario with 10 agents, 12 ticks and scripted replies, in a window of 1280×800 px. One run, not repeated:

- An event reads `action:undecided paolo speak: …`. None of the 199 events that the API gave had the name of the agent.
- An event does not lead to who acted: it takes two clicks, through **Agents**, and leaves the log. **Why?** takes one click and also leaves the log.
- No page says who changed after an intervention, except **Policy impact** in the report, which gives totals.
- The number of clicks for the common tasks is about the same with either option below. We have not tried them with users.

The first three can be fixed without touching the menu. The menu is a separate choice, and it is the one that others will build on: addresses, the guide and every later view.

## Options

1. **One page for each feature**, as now. Everything is one click away for who knows its name. Addresses, tests and the guide stay as they are. The menu grows with each view, and on a phone it stays behind a button. It fits a tool that developers open to find an error.
2. **A few areas around the running world.** The menu stays at four entries and the settings, also with RM-040, and says which question each one answers. Some features go one level deeper, **People** can get crowded, and the addresses that people have saved need a mapping.

## Recommendation

Option 2, in two steps. The maintainer chose this direction on 2026-12-29. The table below is still to be accepted.

| Area | Question it answers | What goes there |
|---|---|---|
| **Now** | What is happening, and who changed? | Dashboard, Event Log |
| **People** | Who are they, and what do they know of each other? | Agents, Relationships, Perception, Conversations, Semantic Search, the views of RM-040 |
| **Results** | What came out of this run? | Report |
| **Runs** | Which runs are there, and how do I start or compare them? | Scenarios, World Runs |
| Settings | What is connected? | Store Setup, and the cards of the dashboard about stores, cost and latency |

1. **First step, RM-079.** Events are sentences with names. An agent and the reason for an action open in a panel beside the page. The first page says what is happening, who changed and after which intervention. The menu does not change. This step is useful with both options, so it does not wait for this ADR to be accepted.
2. **Second step, RM-081.** The menu shows the areas. The addresses of today keep opening what they open now. This step waits for this ADR, and comes before the views of RM-040.

The areas do not answer OQ-001. If Studio turns out to be mainly for developers who look for errors, the order of the areas and which one opens first can change, or option 1 becomes the better one. That is why the menu comes second.

## Consequences

- A new view goes in an area, not in the menu. A view that fits in none needs a new decision.
- Perception, Relationships and Semantic Search take one more click than now.
- The address of a panel is part of the address of the page. The old address of an agent opens the list with the agent in the panel, and that of a reason opens the event log.
- "Who changed" compares two moments. It says *after* an intervention, never *because of* it: only [branches](../guide/studio.md#trying-another-future) can tell the two apart.

## Done when

- The conditions of RM-079 and RM-081 in the [roadmap](../ROADMAP.md) are met.
- A test opens each address of today and finds the same content.
