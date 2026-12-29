# WorldSim Roadmap

What we plan to work on, why, and how we will know it is done.

- **Decisions** behind these items: [decision register](./DECISIONS.md)
- **Evidence** (`AUD-nnn`): [December 2026 audit](./audits/2026-12-audit.md)
- **Competitors and literature**: [landscape review](./research/landscape-2026-12.md)

*Last reviewed: 2026-12-24, against `9e276d4` (1.5.0 plus PR #9); statuses updated at `1b09169`.* The order below is a proposal until the maintainer confirms it.

GitHub also has a finer list of issues with suggested releases, from a separate technical review: [issue 71](https://github.com/francemazzi/worldsim/issues/71). The two lists are not fully mapped to each other yet.

## Where we are

The engine, perception layer, plugins, stores, Studio, reports and first federation phases exist and have unit tests. Several of them do not yet deliver what the docs promise when a simulation runs. The plan is therefore:

1. **Now**: make existing promises true and safe.
2. **Next**: make results reproducible and measurable.
3. **Later**: add the capabilities that set WorldSim apart.

**Size**: S, M or L, relative to each other. **Status**: `todo`, `doing`, `blocked`, `done`.

## Now — correct, honest, safe

| ID | Item | Why | Needs | Size | Status | Done when |
|---|---|---|---|---|---|---|
| RM-001 | Import works after a plain install | AUD-004, [issue 46](https://github.com/francemazzi/worldsim/issues/46) | — | S | done | An empty project installs the package and imports it without optional drivers |
| RM-002 | CI on pull requests, working lint | AUD-040, AUD-041, [issue 44](https://github.com/francemazzi/worldsim/issues/44) | ADR 015 | S | done | Typecheck, lint, tests, build and the install check run on every pull request |
| RM-003 | Secure defaults for Studio, streaming, federation and control events | AUD-030, AUD-031, AUD-032 | ADR 016 | M | done | Unauthenticated, foreign and forged requests are refused in tests, and `SECURITY.md` exists |
| RM-004 | Agents reliably hear each other | AUD-001, AUD-023 | ADR 006, [issue 48](https://github.com/francemazzi/worldsim/issues/48) | M | done | Each message is delivered exactly once at any concurrency or latency |
| RM-005 | Interventions reach agents, in every runner | AUD-002, AUD-008 | ADR 008 (resources, prices, adding or removing agents and entities still to do) | M | doing | The announcement and rule appear in the prompts of the right agents, at the right tick; the demo shows it |
| RM-006 | Governance that enforces | AUD-003 | ADR 007 (`enforce` available in 1.7, default in 2.0), RM-004 | L | done | A blocked action is absent from prompts, memory and state; a stop request works |
| RM-007 | Silent actions stay silent, empty senses perceive nothing | AUD-011, AUD-014, [issue 24](https://github.com/francemazzi/worldsim/issues/24) | ADR 011 | S | done | One test per action type and one for `senses: []` |
| RM-008 | Correct public claims | AUD-005, AUD-007, AUD-008, AUD-047 | ADR 010, D-015 | S | doing | Scale, enforcement, determinism and chart statements match the evidence |
| RM-009 | Safe pause, resume and failure | AUD-021, AUD-022, [issue 40](https://github.com/francemazzi/worldsim/issues/40) | — | S | done | Only one tick loop can exist; a failed run ends in a clear state and still runs its cleanup |
| RM-022 | Hourly action quotas renew | [issue 27](https://github.com/francemazzi/worldsim/issues/27) | — | S | done | An agent that used its quota acts again in the next hour, and checking uses no quota |
| RM-023 | Needs change once per event | [issue 28](https://github.com/francemazzi/worldsim/issues/28) | — | S | done | One action satisfies a need once, and ten ticks of sleep leave the base rates unchanged |
| RM-024 | Relationship decay that depends only on time | [issue 36](https://github.com/francemazzi/worldsim/issues/36) | — | S | done | Any update pattern gives the same strength and removes an edge at the same tick |
| RM-025 | Strongest relationships first, in every store | [issue 35](https://github.com/francemazzi/worldsim/issues/35) | — | S | done | One contract test passes in memory and on Neo4j, and a limit always keeps the strongest contacts |
| RM-026 | Stored knowledge reaches the prompt | [issue 38](https://github.com/francemazzi/worldsim/issues/38) | — | S | done | A mock model sees the knowledge of its own world, and failed writes are logged |
| RM-027 | LLM settings that belong to each agent | [issue 30](https://github.com/francemazzi/worldsim/issues/30) | — | S | done | Requests carry the settings of their agent in any creation order, over one client per endpoint and credential |
| RM-028 | Every missed stimulus has a reported reason | [issue 24](https://github.com/francemazzi/worldsim/issues/24) | — | S | done | Reports count drops by reason, with missing positions apart from distance |
| RM-029 | Speech has a language | [issue 25](https://github.com/francemazzi/worldsim/issues/25) | — | S | done | Speech in an unknown language reaches a prompt as a voice, with no words, tags or topic |
| RM-043 | An utterance costs the same however many came before | [issue 21](https://github.com/francemazzi/worldsim/issues/21) | — | S | done | 500 listeners and 100 utterances take 50,000 evaluations, with the same recipients as the full scan |
| RM-044 | A sound costs what its listeners cost | [issue 22](https://github.com/francemazzi/worldsim/issues/22) | RM-043 | S | done | Agents out of reach are not evaluated, and results equal the full scan on generated worlds |
| RM-045 | One record for a message with many readers | [issue 23](https://github.com/francemazzi/worldsim/issues/23) | RM-043 | S | done | 500 recipients share one immutable record, and each reads what it is admitted to |
| RM-046 | Limits that belong to the provider | [issue 33](https://github.com/francemazzi/worldsim/issues/33) | — | S | done | Persons, control agents and embeddings together never exceed the limit of a queue |
| RM-047 | Costs that match the invoice | [issue 31](https://github.com/francemazzi/worldsim/issues/31) | — | S | done | Two equal requests are paid once, and unknown usage is reported as unknown |
| RM-048 | Token budgets that hold | [issue 32](https://github.com/francemazzi/worldsim/issues/32) | RM-047 | S | done | No request is sent beyond the limit, also inside a tool loop, and `degrade` reduces context before it |
| RM-049 | An agent loop without preparation | [issue 34](https://github.com/francemazzi/worldsim/issues/34) | — | S | done | No graph is compiled during a run, and agents without tools use none |
| RM-084 | The prompt does not keep agents from their tools | Found by RM-083 | ADR 010, ADR 012 | S | doing | Agents with tools may call one [instead of answering with JSON](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#the-rule-about-json-answers), the prompt says that naming a tool does not run it, and it ends with a reminder, in both languages and with tests. The reminder is the best of [three changes](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#which-change-to-the-prompt-helps) and was measured [in whole runs](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#the-reminder-in-whole-runs), in Italian and with the engine of 1.9.1: `gpt-oss:20b` closes 80 of 80 requests as the rules say instead of 34, and `qwen2.5` shows no change. Still to do: the same measurement in English, the default since 2.0. Known limit: `llama3.1:8b` [still makes no call in most answers](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#the-reminder-with-other-models) |
| RM-083 | Team or single agent, written or enforced rule | Proposed with the experiment, first use of RM-011 | ADR 007, ADR 010 | M | doing | Scores come from a ledger of what was done, conditions share requests, tools and turns, and tables show intervals. A pilot with a local model is published: every interval includes zero and the two agents hardly spoke, so it does not compare the conditions. A second pilot with `gpt-oss:20b`, whose agents do talk, shows actions that were said and not done. It hinted that the team did worse, but with the reminder of RM-084 neither makes a mistake. Still to do: the same number of turns for whoever closes the requests, more replicas, a person who reviews the claims |
| RM-066 | A rumour that can be traced | [issue 62](https://github.com/francemazzi/worldsim/issues/62) | ADR 010 | M | done | No exposure without a chain of deliveries, no exposure without the rumour, four comparable conditions. A [study of 16 runs](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#study-28-december-2026) with a local model is published. The first person told the news in 5 runs of 12, so it does not rank the conditions. A model, not a person, checked the meaning of 14 sentences (D-023) |
| RM-064 | A first result without an API key | [issue 68](https://github.com/francemazzi/worldsim/issues/68) | — | S | done | The offline demo runs in CI from the packed library, without key or network, and names the recipients and the changed decisions. |
| RM-065 | New installations are tested as users get them | — | ADR 015 | S | done | CI runs the tests with the newest dependencies that `package.json` allows, and an agent acts in the packed library |
| RM-062 | Needs follow the time of the world | [issue 29](https://github.com/francemazzi/worldsim/issues/29) | — | S | done | An agent that is skipped or paused gets as thirsty as an active one; only sleep hours count as sleep |
| RM-063 | A declared length for ticks | [issue 29](https://github.com/francemazzi/worldsim/issues/29) | ADR 017 | M | done | Ten ticks of one minute and one of ten minutes give the same needs; hourly limits and memory follow the time of the world |
| RM-072 | [An emergence study](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#the-emergence-study) with balanced roles, replicas and a control | [issue 64](https://github.com/francemazzi/worldsim/issues/64), [issue 10](https://github.com/francemazzi/worldsim/issues/10) | ADR 010 | M | done | Each model plays each role, every published run has the shock, and the analysis finds a known effect and no false one |
| RM-071 | One package with boundaries, and a smaller installation | [issue 69](https://github.com/francemazzi/worldsim/issues/69) | ADR 021 | S | done | Lint fails when the core imports a domain, and a first installation is under the limit in CI |
| RM-070 | [Rules for the crowd](./scaling.md#rules-for-the-crowd) | [issue 65](https://github.com/francemazzi/worldsim/issues/65) | ADR 020 | M | done | Agents on rules make no model calls and obey the same perception and governance. 5,000 agents complete a run on a mock model |
| RM-069 | [Connected worlds resume together](./federation.md#going-on-after-an-interruption) | [issue 70](https://github.com/francemazzi/worldsim/issues/70) | ADR 019, RM-037 | M | done | A message on its way is delivered once after an interruption, and worlds that resume from different places are refused |
| RM-068 | [Two futures in a few lines](./guide/getting-started.md#two-futures-in-a-few-lines) | [issue 67](https://github.com/francemazzi/worldsim/issues/67) | ADR 018, RM-033, RM-034 | M | done | The example of the guide runs in CI, and `createWorld` gives the events of the same world built with `WorldEngine` |
| RM-067 | [Why did they act?](./guide/studio.md#why-did-they-act) | [issue 58](https://github.com/francemazzi/worldsim/issues/58) | RM-005 | M | done | From an action in Studio to what the agent read, what it missed and why, the verdict and the effects, all from the journal |
| RM-061 | Studio with large and fast worlds | [issue 60](https://github.com/francemazzi/worldsim/issues/60) | — | M | done | 1,000 events in a frame are one message without loss, a client that returns recovers, and lists keep a bounded number of nodes with 10,000 items |
| RM-060 | Studio shows the run you asked for | [issue 59](https://github.com/francemazzi/worldsim/issues/59) | — | S | done | With two worlds loaded, every endpoint answers from the requested one, and an unknown id is a 404 |
| RM-059 | Resources that run out | [issue 49](https://github.com/francemazzi/worldsim/issues/49) | RM-055. It uses the state entities already have: the world state of ADR 013 stays with RM-030 | M | done | Two agents and one unit give one success, and the balance closes for any sequence of uses |
| RM-058 | Reports of long runs | [issue 53](https://github.com/francemazzi/worldsim/issues/53) | RM-012 | S | done | A report of 1,000 agents and 1,000 ticks reads each action a constant number of times |
| RM-057 | One scenario compiler and one runner | [issue 43](https://github.com/francemazzi/worldsim/issues/43) | ADR 008 | M | done | One file gives the same events through CLI, Studio, evaluation and API |
| RM-056 | Tool effects, and external calls made once | [issue 41](https://github.com/francemazzi/worldsim/issues/41) | ADR 007 | M | done | Repeating a run with its ledger sends nothing twice |
| RM-055 | Plugin phases: validate, after the commit, rejected | [issue 42](https://github.com/francemazzi/worldsim/issues/42) | ADR 007 | M | done | A rejected action changes no resource and no need |
| RM-054 | Familiarity, trust and agreement kept apart | [issue 37](https://github.com/francemazzi/worldsim/issues/37) | — | S | done | Hearing someone often does not raise trust |
| RM-053 | Isolated storage | AUD-024, [issue 39](https://github.com/francemazzi/worldsim/issues/39) | RM-015 | M | done | Clearing one run leaves the others intact, on every store |
| RM-080 | Scenarios start from Studio again | [Studio review](#studio-review) | — | S | done | A test opens the Scenarios page, sees the presets and starts one, and lint fails when the page calls a function that does not exist |
| RM-073 | Report charts that show the right tick | [Studio review](#studio-review) | — | S | done | A test on a known run finds the mood and the energy of each tick, from tick 0, above its own label; a missing or unknown mood is not drawn as neutral |
| RM-074 | Pause, resume and stop a world from Studio | [Studio review](#studio-review) | ADR 016 | M | done | One action pauses, resumes or stops the selected world and no other; stopping asks for confirmation; the page shows the state that the engine reports |
| RM-075 | Studio with a keyboard, a screen reader and a phone | [Studio review](#studio-review) | — | M | done | A test goes from the menu to an agent, an event and a report with the keyboard alone; pages have headings and landmarks; text reaches a contrast of 4.5:1; nothing is cut off at a width of 375 px |
| RM-076 | One language on each Studio page | [Studio review](#studio-review) | D-022 | S | done | No page mixes languages, and a test fails when a label is not in the chosen one |

**Version 1.9** contains, without breaking existing worlds ([D-014](./DECISIONS.md)): the simulated clock (RM-063), the run journal (first part of RM-010), the economy plugin (RM-032 on the base of RM-030) and beliefs (RM-031).

**Version 2.0** contains:

- the changes in default behaviour: message delivery (RM-004), enforcing governance (RM-006), English prompts (RM-016) and refusing databases without a scope (RM-053, [D-024](./DECISIONS.md));
- replay (RM-010), checkpoints (RM-037), forks (RM-033), branch comparison, also in Studio (RM-034), and the irrigation demo (RM-042).

Suggested order: RM-001 and RM-002, then RM-003, RM-008 and RM-009, then RM-004, RM-005, RM-007 and RM-006.

## Next — reproducible and measurable

| ID | Item | Why | Needs | Size | Status | Done when |
|---|---|---|---|---|---|---|
| RM-010 | Seeds, stable IDs, [record and replay](./guide/run-journal.md#repeating-a-run), run manifest | AUD-010, [issue 55](https://github.com/francemazzi/worldsim/issues/55) | ADR 009, RM-004 | L | done | Replaying a recording gives the same event log with no model calls |
| RM-011 | Evaluation harness with repeated runs, controls, baselines and assertions | AUD-009, AUD-005, [issue #10](https://github.com/francemazzi/worldsim/issues/10) | ADR 010, RM-005 | L | doing | Reports show intervals; the cross-vendor study balances models across roles (done with RM-072); perception has an ablation |
| RM-012 | Metrics that mean what they say | AUD-006, [issue 52](https://github.com/francemazzi/worldsim/issues/52) | ADR 010, RM-007 | M | done | Links stated by the model and links inferred by the engine are counted apart; a chain of unrelated messages scores low; totals do not depend on what the engine keeps |
| RM-013 | Working benchmarks with published numbers | AUD-007, [issue 20](https://github.com/francemazzi/worldsim/issues/20), [issue 47](https://github.com/francemazzi/worldsim/issues/47) | ADR 010 | M | done | A tiered table lists agents, ticks, latency, tokens and cost, with mock and real models separate |
| RM-014 | Attention that skips model calls | AUD-012, [issue 26](https://github.com/francemazzi/worldsim/issues/26) | ADR 011, RM-007 | M | done | Nothing attended means no call; the saving is reported; the default interval for agents with goals is backed by measurements |
| RM-015 | Integration tests against real stores | AUD-042, [issue 45](https://github.com/francemazzi/worldsim/issues/45) | ADR 015, RM-002 | M | done | Tests import the shipped stores, and a missing service fails the job |
| RM-016 | Prompt locale packs | AUD-045 | ADR 012 (ships in 2.0) | M | done | `en` and `it` are complete; no mixed-language prompts. [Reasons that also go to the log](./guide/creating-scenarios.md#the-language-of-the-prompts) stay in English |
| RM-017 | Traceable releases | AUD-043 | ADR 015 | S | todo | Tag, version and changelog agree on every release |
| RM-018 | Validated agent state | AUD-016 | — | S | todo | Out-of-range or mistyped values are clamped or refused, and logged |
| RM-019 | Docs checked against the code | AUD-044, AUD-046 | RM-002 | M | doing | Snippets compile in CI, dead links fail the build, the Docker image starts and its Studio can be reached (it needs a host and a token since RM-003) |
| RM-020 | Privacy checks before execution | AUD-033 | ADR 007, RM-006 (done in `enforce` mode, the default in 2.0 with a control agent; `observe` still redacts afterwards) | M | doing | Without consent, nothing is executed, published or stored |
| RM-021 | Guardrails for tools | AUD-034 | ADR 016 | M | todo | Arguments are validated; time, size and destination limits apply; results are not re-broadcast as speech |
| RM-077 | Studio charts that can be read. New views over time stay with RM-040 | [Studio review](#studio-review) | RM-073 | M | done | Every chart has a legend and shows its values on hover and as a table; colours can be told apart by people with colour blindness; with 10 agents one can be followed without the others in the way; names of relationships do not overlap; text is sharp on high-density screens |
| RM-078 | An address for each Studio page | [Studio review](#studio-review) | RM-060 | S | done | Reloading or opening a copied address gives the same page, run and agent, and the back button works; the address never holds the token |
| RM-085 | Needs in units of time: `changePerHour`, and sleep hours as times of day | [D-025](./DECISIONS.md) | ADR 017, RM-063 | M | todo | A scenario can use the new names, one with the old names gives the same run as before, and giving both for the same need is an error |

## Later — what sets WorldSim apart

| ID | Item | Why | Needs | Size | Status | Done when |
|---|---|---|---|---|---|---|
| RM-030 | World state with coded outcomes | AUD-019, AUD-020 | ADR 013 | L | todo | Quantities are conserved under any sequence of actions |
| RM-031 | Better memory, then explicit beliefs. `BeliefsPlugin` is done ([issue 50](https://github.com/francemazzi/worldsim/issues/50)); the plot of belief over time is not | AUD-017, AUD-018 | ADR 014, RM-004 | L | doing | Every belief traces back to its evidence; rumour runs plot belief over time |
| RM-032 | Economy module. `EconomyPlugin` is done ([issue 66](https://github.com/francemazzi/worldsim/issues/66)); prices set by agents are not | AUD-019 | RM-030 | L | doing | A price shock propagates through trades between agents |
| RM-033 | [Counterfactual branches](./guide/run-journal.md#trying-another-future) | Landscape review, [issue 56](https://github.com/francemazzi/worldsim/issues/56) | RM-005, RM-010 | L | done | Two branches share history up to tick *t* and differ only by the intervention |
| RM-034 | Compare runs side by side, [in the library](./guide/run-journal.md#comparing-runs) and [in Studio](./guide/studio.md#trying-another-future) | Old phase 4, issues [57](https://github.com/francemazzi/worldsim/issues/57) and [61](https://github.com/francemazzi/worldsim/issues/61) | RM-010, RM-012 | M | done | Studio shows the differences between two runs |
| RM-035 | Validation against real data | Landscape review | RM-011 | L | todo | One scenario is compared with a public dataset and a simple baseline |
| RM-036 | Walls, doors and partial intelligibility | AUD-013, AUD-015 | ADR 011 | M | todo | Occlusion works from geometry, not only from labels |
| RM-037 | [Resumable runs](./guide/run-journal.md#going-on-after-an-interruption) | AUD-024, [issue 54](https://github.com/francemazzi/worldsim/issues/54) | ADR 009 | L | done | A stopped run resumes |
| RM-038 | Scale with real models | AUD-007 | RM-013, RM-014 | L | todo | Published tiers at 50, 100 and more agents over long runs |
| RM-039 | Federation phases 2 to 5 | Old phase 5, [federation](./federation.md) | ADR 001, RM-003 | L | todo | Directory, calls and travel work across worlds |
| RM-040 | Studio views for relationships, moods and beliefs over time | Old phase 4 | RM-012 | M | todo | Views read from recorded runs |
| RM-079 | The first page of Studio says what is happening, and details open beside the page | [Studio review](#studio-review) | RM-074, RM-078 | M | done | The first page says what is happening, who changed and after which intervention; events read as sentences with names; an agent and the reason for an action open without leaving the page; the menu does not change |
| RM-081 | The menu of Studio in a few areas, instead of one page for each feature. Before the views of RM-040 | [Studio review](#studio-review) | ADR 022 (proposed), RM-079 | M | todo | The menu shows the areas of the ADR; a test opens each address of before and finds the same content |
| RM-082 | WorldSim is presented as a simulator of groups, not of villages | Requested by the maintainer | — | M | doing | The README, the docs home page, the package description and the default demo start from a company, a policy or a team. Done so far: the texts, and an office as the default demo, which users get with 2.0. Still to do: ready scenarios for a public policy outside the village and for a team that loses a person; new images for the README and Studio |
| RM-041 | SDK for custom interfaces | Old phase 5 | RM-003 | M | todo | An external app can follow and control a run through a documented API |
| RM-042 | [Irrigation consortium demo](./guide/example-scenarios.md#one-reservoir-two-ways-to-share-it) comparing two water policies | [Issue 63](https://github.com/francemazzi/worldsim/issues/63) | RM-033, RM-034, RM-059 | M | done | Without a model, the water balance closes in both branches, which are identical up to the fork. Whether people would negotiate like this is a question for real data (RM-050) |

## Studio review

RM-073 to RM-080 are done. RM-081 is the part of RM-079 about the menu, which waits for [ADR 022](./adr/022-studio-areas.md). All of them come from the code at `8639f70` and from one run, not repeated, of the `community-demo` scenario: 10 agents and 8 ticks, with scripted replies instead of a model. Conversations, Semantic Search and an active perception layer were not tried.

| Item | What was found |
|---|---|
| RM-080 | The Scenarios page stayed on "Loading...". It [called `loadScenarios`](https://github.com/francemazzi/worldsim/blob/8639f70/src/studio/ui/app.js#L413), which [PR 127](https://github.com/francemazzi/worldsim/pull/127) had removed. Version 1.9.1 is not affected. Fixed in [PR 138](https://github.com/francemazzi/worldsim/pull/138) |
| RM-073 | The [mood heatmap](https://github.com/francemazzi/worldsim/blob/8639f70/src/studio/ui/app.js#L2229) put tick 1 under the label T0 and left out tick 0. It drew missing and unknown moods in the grey of neutral. The [energy chart](https://github.com/francemazzi/worldsim/blob/8639f70/src/studio/ui/app.js#L2301) started to the left of its axis |
| RM-074 | The Scenarios page said to [stop the running simulation](https://github.com/francemazzi/worldsim/blob/8639f70/src/studio/ui/app.js#L1544), but no page had a control for it. The [socket commands](https://github.com/francemazzi/worldsim/blob/8639f70/src/studio/StudioServer.ts#L310) act on one agent, while `WorldEngine` can already pause, resume and stop a world |
| RM-075 | None of the 11 menu entries could be reached with the keyboard, and pages had no headings. White on the [primary button](https://github.com/francemazzi/worldsim/blob/8639f70/src/studio/ui/style.css#L274) had a contrast of 2.53:1 (WCAG formula, `#ffffff` on `#58a6ff`). In a window of 375 px the menu left 155 px to the page. Tests cover the keyboard, the structure and the colours of the stylesheet. The width was measured once by hand in a browser, on 17 views of the same scenario with 12 ticks, and no real screen reader was tried |
| RM-076 | The Report page has an English title and [Italian tabs](https://github.com/francemazzi/worldsim/blob/8639f70/src/studio/ui/app.js#L1676). The same page showed Italian text that `src/analysis` wrote: the reasons of the archetypes and the narrative. The test looks at the endings of words, so a few Italian words can get through |
| RM-077 | The heatmap has no legend, and no chart gives a value when pointed at. The energy chart draws one line for each agent, two of them in [similar greens](https://github.com/francemazzi/worldsim/blob/8639f70/src/studio/ui/app.js#L2292). The graph writes [the type on every relationship](https://github.com/francemazzi/worldsim/blob/8639f70/src/studio/ui/app.js#L515). Canvases ignore the pixel density of the screen. While fixing it, `/api/graph` turned out to keep one direction of each relationship and to leave out the other: it gave 36 of the 72 of the same scenario. Tests compute how colours look with protanopia, deuteranopia and tritanopia, from a published model. Nobody with colour blindness has tried them |
| RM-078 | The address was the same on every page, so reloading went back to the dashboard. The filters of the event log, the text of a search and the runs chosen for a comparison are still not in the address |
| RM-079 | The dashboard began with five totals, and no page said who had changed after an intervention. The event log shows internal names, such as `action:executed`, and in this run it showed the IDs of agents instead of their names. An agent and the reason for an action took the place of the page |
| RM-081 | The menu has 11 entries at the same level, one for each feature |

Next: RM-081, once ADR 022 is accepted.

## Exploring — not committed

| ID | Idea | What would make us commit |
|---|---|---|
| RM-050 | Agri-food scenarios based on real data, beyond the demo in RM-042, for example an input-price and irrigation shock in the Po valley | A dataset, a partner and a question (OQ-007), after RM-030 and RM-032 |
| RM-051 | Hosted sandbox | RM-003 done, and a budget for model costs |
| RM-052 | Visual perception from images | A scenario that text cannot represent |

## From the previous roadmap

| Previous item | Status now |
|---|---|
| Simulation loop, agents, plugins, rules, persistence (phase 1) | Shipped. Gaps: RM-004, RM-006, RM-015, RM-037 |
| Streaming, Studio, CLI (phase 2) | Shipped |
| Benchmark suite (phase 2) | Shipped, measuring again since RM-013 |
| Evaluation scenarios, scenario loader and runner (phase 3) | Shipped as JSON, without repeated runs: RM-011 |
| Automated reports (phase 3) | Shipped |
| Community templates and contributing guide (phase 3) | Shipped |
| Deterministic replay (phase 4) | RM-010 |
| Run comparison with diffs (phase 4) | RM-034 |
| Advanced visualisations (phase 4) | Relationship graph and mood charts are in Studio; the rest is RM-040 |
| Hosted sandbox, SDK (phase 5) | RM-051, RM-041 |
| Multi-world federation (phase 5) | Phases 0 and 1 shipped; the rest is RM-039 |

The perception layer was never on the old roadmap and shipped in 1.4.x and 1.5.x.

## Maintenance

- A pull request that changes an item updates its status here. Finished items stay until the next release, then move to the changelog.
- IDs are never reused. New work takes the next free number in its section and needs a reason and a "done when".
- An item that needs a Proposed ADR does not start until the ADR is accepted.
- Priorities are reviewed at each release, and a new audit adds a file under `docs/audits/`.
