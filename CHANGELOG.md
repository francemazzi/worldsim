# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [2.0.0] - 2026-12-30

A run can be repeated, resumed, branched and compared, because the speed of the model no longer changes the
outcome. Some defaults change, so existing worlds can behave in another way or need a small edit: read
[upgrading to 2.0](https://github.com/francemazzi/worldsim/blob/main/docs/guide/upgrading.md#from-19-to-20)
first. Breaking changes come first under "Changed".

### Added

- `evaluation/refunds`: an experiment with repeated runs that compares a team of two agents with a single one, and
  a rule in the prompt with the same rule enforced by code. It scores what the agents did, not what they said.
  [Pilots with local models](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#the-refund-office) are published with their data and limits.
- `locale`, in `WorldConfig` and in scenarios, chooses the language of the built-in prompts, tools and tool
  results: `"en"` or `"it"`. The manifest of a journal says which one, with the version of the prompts and
  whether verdicts blocked. Plugins can offer their tools in more languages with `toolsIn(locale)`. See
  [The language of the prompts](https://github.com/francemazzi/worldsim/blob/main/docs/guide/creating-scenarios.md#the-language-of-the-prompts).
- A first study with the rumour experiment, 16 runs on a local model, with its data and limits. The runner can do
  several runs side by side with `--at-once`, goes on from the runs already in its folder, and says in how many
  runs the first person told the news. A model checked the meaning of 14 sentences, and the counts did not change
  ([#62](https://github.com/francemazzi/worldsim/issues/62)).
- An emergence study with two local models of different vendors, in all six balanced ways to give them to four
  roles, with repetitions and runs without the shock. Living with the other model made no visible difference.
  `evaluation/emergence` runs it again with your models. See
  [The emergence study](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#the-emergence-study)
  ([#64](https://github.com/francemazzi/worldsim/issues/64),
  [#10](https://github.com/francemazzi/worldsim/issues/10)).
- Populations that mix models and rules. With `AgentConfig.policy` a function decides in place of the model, and
  the agent perceives and acts under the same rules as the others. `AgentConfig.promotion` gives an agent a
  stronger model for some ticks, within the limits of `WorldConfig.promotions`. See
  [Rules for the crowd](https://github.com/francemazzi/worldsim/blob/main/docs/scaling.md#rules-for-the-crowd)
  ([#65](https://github.com/francemazzi/worldsim/issues/65)).
- `replay: { from }` repeats a recorded run with no call to models, embeddings, external tools, MCP servers
  or other worlds. Every prompt, tool result and state is compared with the recording, and a difference
  ends the run with a `ReplayMismatchError` that says at which tick and for whom. `JournalReader.ticks()`
  reads the state at each tick without running anything. See
  [Repeating a run](https://github.com/francemazzi/worldsim/blob/main/docs/guide/run-journal.md#repeating-a-run)
  ([#55](https://github.com/francemazzi/worldsim/issues/55)).
- `replay: { from, then: "live" }` goes on with a run that was interrupted, also in another process, from its
  last complete tick. External calls already made are not made again. See
  [Going on after an interruption](https://github.com/francemazzi/worldsim/blob/main/docs/guide/run-journal.md#going-on-after-an-interruption)
  ([#54](https://github.com/francemazzi/worldsim/issues/54)).
- Several runs can start from the same past: with `untilTick` each branch repeats it without calls and then
  goes its own way, with its own `runId`, journal, stores and budget. See
  [Trying another future](https://github.com/francemazzi/worldsim/blob/main/docs/guide/run-journal.md#trying-another-future)
  ([#56](https://github.com/francemazzi/worldsim/issues/56)).
- `compareRuns()` compares two or more recorded runs without Studio: values at each tick, also of your own
  metrics, the first difference and what it is, and how much replicas differ. It warns about comparisons
  that are not fair. See
  [Comparing runs](https://github.com/francemazzi/worldsim/blob/main/docs/guide/run-journal.md#comparing-runs)
  ([#57](https://github.com/francemazzi/worldsim/issues/57)).
- "Why?" next to each action in the event log of Studio, and `explainAction()` in code, show what the agent
  read, what did not reach it and why, the rules and the verdict, what followed and the cost, from the
  journal of the run. `--record <folder>` writes the journals of the runs started from the command line. See
  [Why did they act?](https://github.com/francemazzi/worldsim/blob/main/docs/guide/studio.md#why-did-they-act)
  ([#58](https://github.com/francemazzi/worldsim/issues/58)).
- World Runs in Studio starts a branch from a tick of a run, with an intervention and replicas, compares two
  or more runs tick by tick with the first difference marked, and downloads the comparison with version,
  settings, costs and errors. See
  [Trying another future](https://github.com/francemazzi/worldsim/blob/main/docs/guide/studio.md#trying-another-future)
  ([#61](https://github.com/francemazzi/worldsim/issues/61)).
- `examples/irrigation-consortium`: two ways to share the same water from the same past, without a model.
  Tests check that the water balance closes and that nobody knows the forecast before it reaches them
  ([#63](https://github.com/francemazzi/worldsim/issues/63)).
- `createWorld()` runs, forks and compares worlds in a few lines, from a scenario of your own or from the
  built-in `agricultural-community`. `createExperiment()` runs branches with replicas from one past.
  `WorldEngine` does not change. See
  [Two futures in a few lines](https://github.com/francemazzi/worldsim/blob/main/docs/guide/getting-started.md#two-futures-in-a-few-lines)
  ([#67](https://github.com/francemazzi/worldsim/issues/67)).
- `planFederationResume()` lets connected worlds go on together after an interruption. Messages on their way
  are delivered once, and worlds that would resume from different places are refused. See
  [Federation](https://github.com/francemazzi/worldsim/blob/main/docs/federation.md#going-on-after-an-interruption)
  ([#70](https://github.com/francemazzi/worldsim/issues/70)).
- Studio can pause, resume and stop the world on screen, and scripts can do it with `POST /api/world/pause`,
  `/resume` and `/stop`. Lists of worlds and runs, and the types `StoredRunSummary` and
  `LiveReportResponse`, have a new status, `"paused"`. See
  [Pause, resume and stop](https://github.com/francemazzi/worldsim/blob/main/docs/guide/studio.md#pause-resume-and-stop).
- Studio works with the keyboard alone and on a phone. Pages have titles, headings and landmarks for screen
  readers, each chart has a description, and the title of the browser tab says which page is open. On a
  small screen the menu opens on demand, and wide charts and tables scroll inside their own box.
- Each page of Studio has its own address, with the run it is about. Reloading keeps the page, a copied address
  opens the same agent, action or section of the report, and the back button works. **Open** in World Runs
  shows any run, also when a later one has the same world. `request:snapshot` and
  `/api/worlds/:worldId/report/live` accept a `runId`. See
  [Addresses](https://github.com/francemazzi/worldsim/blob/main/docs/guide/studio.md#addresses).
- Each chart of Studio has a legend, says its values under the pointer and shows them as a table with
  **Show values**. In the energy chart you choose up to three agents to follow, and the others stay in grey.
  Pointing at an agent of the relationship graph leaves only its own relationships in view. See
  [Reading the charts](https://github.com/francemazzi/worldsim/blob/main/docs/guide/studio.md#reading-the-charts).
- The dashboard of Studio says what is happening, who changed and after which intervention, and
  `GET /api/changes` gives the same to scripts. See
  [What is happening, and who changed](https://github.com/francemazzi/worldsim/blob/main/docs/guide/studio.md#what-is-happening-and-who-changed).

### Changed

- **Breaking:** in a world with a control agent, actions that it blocks no longer take effect, and neither do
  actions without a usable verdict. Set `governance: { mode: "observe" }` to only record verdicts, as before. See
  [Governance: watch or decide](https://github.com/francemazzi/worldsim/blob/main/docs/guide/creating-scenarios.md#governance-watch-or-decide).
- **Breaking:** the engine refuses a Redis, Neo4j or pgvector store without a scope. It used to warn, and worlds
  with the same agent names shared their data. Pass `store.scoped({ worldId })`: the error shows the lines to
  write. See [Several worlds or runs on one database](https://github.com/francemazzi/worldsim/blob/main/docs/persistence.md#several-worlds-or-runs-on-one-database).
- **Breaking:** the verdict `approved` is called `allowed`.
- **Breaking:** prompts, tools and tool results are in English. They were in Italian in every world. Set
  `locale: "it"` to keep them. The fields of the results of the built-in tools are in English too, and so are
  the options of `observe_environment`.
- **Breaking:** `pdf-parse` is an optional peer dependency. Worlds with rules in PDF files need
  `npm install pdf-parse`, and the error says so. A first installation takes about 100 MB instead of 186
  ([#69](https://github.com/francemazzi/worldsim/issues/69)).
- **Breaking:** what agents say and do during a tick is noticed in the next one, in every mode, and each
  message is read once. Agents think at the same time and act one at a time, in an order drawn from
  `WorldConfig.seed` or set by `AgentConfig.priority`. The speed of the model and
  `maxConcurrentAgents` no longer change the outcome
  ([#48](https://github.com/francemazzi/worldsim/issues/48)).
- **Breaking:** the chances of the life skills are drawn from `WorldConfig.seed`, and IDs come from tick,
  agent and count instead of the clock, so that a run can be repeated. Give each repetition of an
  experiment its own seed. Plugins can use the new `worldRandom()` and `worldNow()`
  ([#55](https://github.com/francemazzi/worldsim/issues/55)).
- **Breaking:** the journal has format 2. Journals of 1.9 are read with 1.9.
- **Breaking:** `getMessages()` of `MessageBus` returns what the agent has not read, not everything published in
  that tick. Its option `onPrivateMessageExpired` is called `onMessageExpired`.
- The README, the home page of the docs and the package description present WorldSim as a simulator of groups:
  a company, a public policy, a team of AI agents or a team of people. The village is one of the examples.
  The code example is a support team with a tool.
- `npx worldsim demo` runs an office, in English, where the launch date changes. The Italian village is now
  `npx worldsim demo village`. Both also run with `--offline`.
- Events in Studio read as sentences with the names of the agents. An agent, and the reasons of an action, open
  beside the page instead of in place of it. Addresses from before still work.
- The mood heatmap of Studio colours how pleasant a mood is, with the values that the report uses, and writes
  the mood where there is room. Before, several moods had the same colour or two similar ones. The colours of
  every chart can be told apart with the common kinds of colour blindness.
- Studio is in English only. The report page had Italian sections, titles and messages. The `rationale` of an
  archetype, also in the JSON report and in the CSV, and what `generateNarrative()` writes are in English too,
  with the quotes of the agents as they said them.
- Messages to other worlds leave at the end of the tick. A tick that fails sends none
  ([#70](https://github.com/francemazzi/worldsim/issues/70)).
- Messages wait for an agent that is paused. `messageRouting.speechTtlTicks` and `maxUnread` limit them.
- In `enforce` mode `validate` is asked again before the action takes effect when others acted in the
  meantime, so two agents cannot both be allowed to take the last unit.

### Fixed

- The prompt said that naming a tool is enough to use it, which is false, and told agents to answer *only* with JSON.
  Some models then wrote their tool calls as text. Agents with tools now read that they must make a tool call, and
  the prompt ends by reminding them. Agents without tools get the same prompt as before. In 20 runs of a refund
  office with each prompt, on 1.9.1 and in Italian, the reminder and the true sentence took `gpt-oss:20b` from 34 to 80
  requests of 80 closed as the rules say, and `qwen2.5:7b` from 49 to 48. The English text has not been measured. See
  [the measurement and its limits](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#the-reminder-in-whole-runs).
- A control agent that listed what to watch as objects then read `[object Object]` in place of each one.
- In perception mode each agent read again every utterance of the tick to find its own, so the cost of a
  tick grew with the square of the population. Now each utterance is read once.
- A run that ended with `stop()` can be repeated and resumed, and so can a run in which an agent wrote to
  another world.
- In Studio, text on bright buttons, disabled controls and hints in empty fields could not be read well.
  All text now has a contrast of at least 4.5:1.
- An update of the world took the keyboard focus away from the button that had it in Studio.
- With several worlds and none chosen, Studio could open one or another of them at each visit. It now opens the
  one that the guide says.
- An answer that came late could show the report of a run under the name of another one in Studio.
- The page of an agent in Studio showed the agent that was open before until the new one had loaded.
- The dashboard of Studio could count 0 agents during a whole run, when it opened while the world was starting.
- When one of several runs of the same world ended, Studio showed the one on screen as ended too.
- In the report of Studio, the mood heatmap showed each mood under the tick before its own, without tick 0,
  and cut off the end of long runs. The energy chart had the same shift. Both now show every tick under its
  own label. A mood that was not recorded is left empty, and one without a colour of its own is only
  outlined: both used to look neutral.
- `/api/graph` left out one of two relationships of the same type between the same agents, such as how much
  Bruno trusts Anna when Anna trusts Bruno. It now returns both.
- In the relationship graph of Studio, the names of the relationships were written over each other and over the
  agents. Text in the charts was blurred on high-density screens.
- `compareRuns()`, also in Studio, could give a consequence as the first difference: a later turn, or who acted
  next, in place of the answer or the tool result it came from. It now gives the one that came first.

## [1.9.1] - 2026-12-28

The first release on npm since 1.7.0: 1.8.0 and 1.9.0 were not published there, and this version contains
both. **Please upgrade from 1.7.0**, where agents do nothing in a new installation. Read
[upgrading from 1.7](https://github.com/francemazzi/worldsim/blob/main/docs/guide/upgrading.md#from-17-to-18)
first.

### Added

- `examples/water-rationing`: a short scenario in English that prints a readable transcript and runs on a
  local model. `npm run readme:demo` draws the README animation from its saved output.
- `engines` in `package.json`: WorldSim needs Node.js 22 or later, which was true but not declared.

### Changed

- New README, with the offline demo and a real run at the top, and more npm keywords
  ([#68](https://github.com/francemazzi/worldsim/issues/68)).
- The cross-vendor diagram has a new layout, because labels ran out of their boxes. The chart now says
  that its shock was not applied, and draws no conclusion
  ([#64](https://github.com/francemazzi/worldsim/issues/64)).
- `docker compose up` needs `WORLDSIM_STUDIO_TOKEN` and publishes Studio on this machine only.

### Fixed

- The Docker image builds and starts, and runs the same demo as `npx worldsim demo`.

## [1.9.0] - 2026-12-28

Nothing that works in 1.8.0 needs a change. The new features are options and plugins, and worlds that do
not use them run as before, except for the fix below.

### Added

- `journal: { directory }` writes everything that happens in a run to files: prompts and answers, tool
  results, messages and who perceived what, decisions, rules and changes of state, with a manifest of
  versions and settings. Credentials are removed. `content: "none"` leaves out texts and values.
  `JournalReader` reads it and detects a cut or missing entry. See
  [Recording a run](https://github.com/francemazzi/worldsim/blob/main/docs/guide/run-journal.md)
  ([#51](https://github.com/francemazzi/worldsim/issues/51)).
- `EconomyPlugin`: accounts, stocks, prices, trades, production and consumption, with sums made by code.
  A trade happens completely or not at all, the books balance at every tick, and an intervention can
  change prices. `FiniteResourcesPlugin` has `take()` and `available()` for other plugins
  ([#66](https://github.com/francemazzi/worldsim/issues/66)).
- `BeliefsPlugin`: agents form beliefs only from what they heard or saw. Code computes the confidence,
  contradictions stay linked, and `trace()` follows a belief back to who first said it. The beliefs in
  `initialState` are loaded, and the untyped map keeps working
  ([#50](https://github.com/francemazzi/worldsim/issues/50)).
- `onTurnInput` tells plugins exactly which messages and percepts an agent is about to read.
- Every run has a `runId`, given by `WorldConfig.runId` or by the engine: `engine.getRunId()` and
  `runId` in the world context. Studio uses the same one.
- `tickMinutes`, in the world or in a scenario, says how much time passes in the world during a tick.
  Hourly limits, needs, sleep, cooldowns, relationship decay, waiting messages and the age of memories
  follow it. The default is one minute, as before
  ([#29](https://github.com/francemazzi/worldsim/issues/29)).

### Fixed

- An agent that has used its `actionsPerHour` acts again when the next hour begins. It used to stay
  inactive for the rest of the run ([#27](https://github.com/francemazzi/worldsim/issues/27)).

## [1.8.0] - 2026-12-28

**Please upgrade from 1.7.0.** In a new installation of 1.7.0 agents do nothing, without an error. See
the first entry under Fixed.

Some behaviour changes, and three store methods that deleted the data of every world are gone. Read
[upgrading from 1.7](https://github.com/francemazzi/worldsim/blob/main/docs/guide/upgrading.md#from-17-to-18) first.

### Added

- A rumour experiment in `evaluation/rumour`: one person gets a detail that nobody could guess, and
  every later exposure is traced back to them, under four ways of routing speech
  ([#62](https://github.com/francemazzi/worldsim/issues/62)).
- `npx worldsim demo --offline`: a small village with scripted replies, without a key or network. It
  shows who heard an announcement and whose decision changed
  ([#68](https://github.com/francemazzi/worldsim/issues/68)).
- `FiniteResourcesPlugin`: an affordance with `consumes` takes units from the `quantity` of its
  entity through the `use_entity` tool. An empty well quenches no thirst, and neither does
  describing a drink from it ([#49](https://github.com/francemazzi/worldsim/issues/49)).
- `actionLog` in the report plugin writes the single actions to a file (`FileActionLog`) instead
  of keeping them in memory, and `getGraphAt(tick)` gives the relationships at a tick
  ([#53](https://github.com/francemazzi/worldsim/issues/53)).
- The report counts proposed, rejected, applied and failed actions apart, in total and for each
  tick (`metrics.actions`, `metrics.byTick`), and splits the links between messages into stated
  by the model, inferred by the engine and verified (`metrics.perception.links`)
  ([#52](https://github.com/francemazzi/worldsim/issues/52)).
- Plugin hook `afterTick`, when everything in a tick has taken effect, and
  `engine.on("event", ...)` for each logged event
  ([#52](https://github.com/francemazzi/worldsim/issues/52)).
- `compileScenario()` and `compileScenarioFile()` check a scenario and return a plan, and
  `createScenario()` runs it. `npx worldsim run <scenario.json>` runs a file, with `--headless`
  and `--live-data` ([#43](https://github.com/francemazzi/worldsim/issues/43)).
- Interventions can change the state of entities with `entityState`, apart from who is told
  ([#43](https://github.com/francemazzi/worldsim/issues/43)).
- `dataSources.weather.recording` replaces the network with a recorded answer
  ([#43](https://github.com/francemazzi/worldsim/issues/43)).
- Tools declare an `effect`. External calls go through a ledger (`tools.ledger`), so a repeated
  run does not send twice, and `tools.external: "replay"` makes none
  ([#41](https://github.com/francemazzi/worldsim/issues/41)).
- Plugin hooks `validate`, `afterCommit` and `onRejected`, which get a copy of the action that
  they cannot change. `plugin:error` events and `engine.getPluginStats()` give the errors and the
  duration of each plugin ([#42](https://github.com/francemazzi/worldsim/issues/42)).
- `recordRelationshipEvidence()` changes trust when a claim proves true or false, and the new
  `agrees` relationship when two agents agree or not. `migrateExposureTrust()` lowers the trust
  that grew only by listening ([#37](https://github.com/francemazzi/worldsim/issues/37)).
- `scoped({ worldId, runId })` on every store gives a view with the data of one world or run,
  so that several can share a database. In Redis, Neo4j and pgvector, `clearScope()` deletes it
  ([#39](https://github.com/francemazzi/worldsim/issues/39)).
- Prices for each model in `observability.pricing.models`, and `metrics.llmUsage` with input
  and output tokens, requests that reached the provider, cache hits and requests of unknown
  usage ([#31](https://github.com/francemazzi/worldsim/issues/31)).
- `ProviderQueue`, set as `llm.queue`, limits concurrent requests and tokens per minute for
  one provider, shared by persons, control agents, summaries and embeddings
  ([#33](https://github.com/francemazzi/worldsim/issues/33)).
- `metrics.perception` in the report counts what was received and, by reason, what was
  not (`dropsByReason`). `missingPositionDrops` separates missing configuration from
  silence, and in perception mode the engine warns at start about agents without a position
  ([#24](https://github.com/francemazzi/worldsim/issues/24)).
- Plugin hook `onPerceptsGathered`, which gets all the percepts of an agent's turn, and
  `gatherPercepts(plugin)` to run an existing `onPerceptDelivered` that way
  ([#21](https://github.com/francemazzi/worldsim/issues/21)).

### Changed

- Benchmarks have three profiles, `bench:router`, `bench:mock` and `bench:real`, in place of
  `bench:report` and `bench:e2e`. The one with a real model needs a spending limit and stops before
  going over it ([#47](https://github.com/francemazzi/worldsim/issues/47)).
- In perception mode an agent with nothing new to decide no longer asks the model, and does not load
  memories or tools. `initiativeInterval` sets after how many quiet ticks it acts on its own, by
  default 5, and reports count `quietTurns`
  ([#26](https://github.com/francemazzi/worldsim/issues/26)).
- Studio stays usable with hundreds of agents: one socket message per frame, lists of 100 rows with
  older events on demand, and only the parts that changed are drawn. Worlds started from Studio now
  show their events live ([#60](https://github.com/francemazzi/worldsim/issues/60)).
- With control agents in `observe` mode, `action:*` events also carry `actionType` and `payload`, as
  they already did in the other modes.
- The report reads each action once, and keeps relationships as differences. Its time grows
  with the number of actions, not with agents times actions
  ([#53](https://github.com/francemazzi/worldsim/issues/53)).
- `metrics.perception.replyRate` is the share of messages answered by another agent that had
  heard them. It used to count topics with two messages, monologues included. `causalCoherence`
  is deprecated and now called `referenceRate`
  ([#52](https://github.com/francemazzi/worldsim/issues/52)).
- Moods and energy in the report are those at the end of each tick, with tick 0 for the start.
  `shock.pre` and `shock.deltas` are `null` when nothing comes before the trigger
  ([#52](https://github.com/francemazzi/worldsim/issues/52)).
- `npx worldsim demo` lasts 6 ticks, announces the rationing at tick 4, uses recorded weather
  and prints a before and after ([#43](https://github.com/francemazzi/worldsim/issues/43)).
- An external call that fails or times out, MCP included, is reported to the agent as
  uncertain and is not made again ([#41](https://github.com/francemazzi/worldsim/issues/41)).
- The built-in plugins that react to actions implement `afterCommit` instead of
  `onAgentAction`. Parallel plugins get their own copy of the actions in `onAgentActionsBatch`
  ([#42](https://github.com/francemazzi/worldsim/issues/42)).
- Hearing someone raises only familiarity (`knows`). Trust (`trusts`) grows when the other
  answers. In perception mode only speech that the agent attended to and understood counts
  ([#37](https://github.com/francemazzi/worldsim/issues/37)).
- The LangGraph graph is compiled once instead of at each iteration, and agents without tools
  no longer use it ([#34](https://github.com/francemazzi/worldsim/issues/34)).
- Delivered messages, their metadata and stimulus payloads are immutable, and a message to
  many recipients is one shared record with one place in the timeline. A plugin that
  changed them in place gets a `TypeError`: return a copy instead. The message of an
  agent that does not understand the speech has no words
  ([#23](https://github.com/francemazzi/worldsim/issues/23)).
- Perception evaluates only the agents a stimulus may reach, found through a grid sized on
  their senses, with the same results as before
  ([#22](https://github.com/francemazzi/worldsim/issues/22)).
- Publishing an utterance evaluates only that stimulus, not the whole tick again.
  `onPerceptDelivered` runs once for each agent and stimulus, with that percept alone
  ([#21](https://github.com/francemazzi/worldsim/issues/21)).

### Removed

- `Neo4jGraphStore.clearAll()`, `PgVectorStore.dropTable()` and
  `PgPersistenceStore.dropTables()`, which deleted the data of every world.

### Fixed

- Agents act again in a new installation. With zod 4.4 or later, which `npm install worldsim` picks,
  every valid answer of the model was refused as `action:invalid` and nobody did anything. If you
  cannot upgrade, install `zod@4.3.6` next to WorldSim 1.7.0.
- Needs grow for every agent at every tick, also for the ones that are skipped or paused. An agent
  recovers from fatigue only in its sleep hours, not while a quota, a cooldown or the active ratio
  keeps it inactive ([#29](https://github.com/francemazzi/worldsim/issues/29)).
- Recall with `semanticTopK: 0` no longer computes an embedding ([#26](https://github.com/francemazzi/worldsim/issues/26)).
- Studio reads memories, relationships, conversations and reports from the run that was asked
  for. An unknown `worldId` or `runId` is a 404 instead of the data of another world, also when
  deleting ([#59](https://github.com/francemazzi/worldsim/issues/59)).
- The totals of the report no longer lose what the event log and the stimulus window had
  dropped, and partial reports no longer repeat violations in the timeline
  ([#52](https://github.com/francemazzi/worldsim/issues/52)).
- The CLI, Studio, the evaluation and the examples run a scenario file in the same way. Before,
  each handled rules, relationships and plugins differently
  ([#43](https://github.com/francemazzi/worldsim/issues/43)).
- Five examples did not start with `npx tsx`: they are now `index.mts`
  ([#43](https://github.com/francemazzi/worldsim/issues/43)).
- The weather of one place is no longer reused for another
  ([#43](https://github.com/francemazzi/worldsim/issues/43)).
- `PgVectorStore.search` applies `filter`, and `PgPersistenceStore.getMemoryEntries` applies
  `offset` also without `limit`. The shipped stores are now tested against real databases on
  every pull request ([#45](https://github.com/francemazzi/worldsim/issues/45)).
- Token budgets reserve an estimate before each request, also inside a tool loop, so a turn
  cannot exceed them. `policy: "degrade"` reduces the context from 80% of a limit, where it
  used to skip ticks. An agent paused at the hour limit resumes when the hour renews
  ([#32](https://github.com/francemazzi/worldsim/issues/32)).
- Token counts, budgets and costs no longer include answers from the response cache. Costs
  price output as output, include the calls of the world itself, and say when they are
  incomplete ([#31](https://github.com/francemazzi/worldsim/issues/31)).
- `maxConcurrentAgents` must be a whole number from 1, or `Infinity`. With 0 the world
  waited forever ([#33](https://github.com/francemazzi/worldsim/issues/33)).
- A world has one tick loop. Pausing and resuming during a tick started a second one.
  `pause()` and `stop()` resolve when no tick is running
  ([#40](https://github.com/francemazzi/worldsim/issues/40)).
- MCP and federation connections close, and `onWorldStop` runs once, also when a world
  reaches `maxTicks` or fails. An error is logged as `world:failed`
  ([#40](https://github.com/francemazzi/worldsim/issues/40)).
- `LocationIndex` finds every agent within the radius. It could miss some across cells and
  the 180th meridian. Entities with `senses` perceive from their own position
  ([#22](https://github.com/francemazzi/worldsim/issues/22)).
- Speech carries the language stated by the action, else the first one the speaker
  declares, so the `language` sense filters it. Words, tags and topic of speech an agent
  does not understand no longer raise its attention. A regional tag matches its language
  (`en` and `en-GB`), and a topic lists only the participants the agent has perceived
  ([#25](https://github.com/francemazzi/worldsim/issues/25)).
- Perception uses the shorter of the stimulus range and the sense radius. `senses: []`
  perceives nothing instead of getting the default senses. Prompts show the position after
  a move and correct centimetres (0.0005 km read as `500cm`). `requirePerception` also
  refuses invalid coordinates. See
  [upgrading](https://github.com/francemazzi/worldsim/blob/main/docs/guide/upgrading.md)
  ([#24](https://github.com/francemazzi/worldsim/issues/24)).
- Every agent uses its own LLM settings. Agents on the same endpoint and model shared the
  adapter of the first one, with its temperature, `maxTokens` and retries. An agent with
  its own `llm` keeps the world's `headers` when it uses the same endpoint. `maxRetries` is
  the real limit: the OpenAI client retried on its own as well
  ([#30](https://github.com/francemazzi/worldsim/issues/30)).
- Consolidated knowledge reaches the agent's prompt. It was stored, but never loaded for
  the world being simulated. `BrainMemory.save()` and `saveBatch()` return which writes
  failed, and the event log gets `memory:write-failed` or `memory:projection-failed`
  ([#38](https://github.com/francemazzi/worldsim/issues/38)).
- `getRelationships` returns the strongest relationships first, in a stable order, and
  applies `limit` after sorting, in memory and in Neo4j. A limit used to cut at random. A
  contact with several relationships counts once towards `maxContacts`
  ([#35](https://github.com/francemazzi/worldsim/issues/35)).
- An action satisfies each need once. A `drink` with a structured verb also matched the
  keyword rule, so it counted twice. Custom rules now come first, then structured rules,
  then keywords, and `NeedsSatisfierPlugin` reads tool results too. Sleep no longer
  raises the base recovery rate of fatigue at every tick
  ([#28](https://github.com/francemazzi/worldsim/issues/28)).
- Relationships decay by the time that has passed, whatever the number of updates. The
  whole time since the last contact was subtracted again at every tick, and twice when
  both agents were active, so relationships last longer than before. They now age for
  inactive agents too. Custom graph stores must save the new field
  `Relationship.lastDecay` ([#36](https://github.com/francemazzi/worldsim/issues/36)).

## [1.7.0] - 2026-12-26

### Added

- `npm run test:integration:local`: tests with a real model through Ollama on this
  computer, outside `npm test` and CI.
- `governance.mode: "enforce"`: actions are judged before they take effect. A blocked
  action leaves no message, stimulus, memory, relationship or state change, a blocked
  tool call never runs, and the agent reads why in its next turn. A missing or
  malformed verdict is a rejection. `governance.checks` adds rules written in code,
  tools can declare `readOnly` and `validate`, and plugins can change a proposal with
  `onActionProposed`, which `privacyCompliancePlugin` uses to redact it first. The
  default stays `observe`, which only records verdicts, until 2.0
  ([#18](https://github.com/francemazzi/worldsim/issues/18),
  [ADR 007](./docs/adr/007-governance-before-commit.md)).
- `WorldConfig.adapterFactory`: a supported way to inject a model adapter, used by
  persons, control agents and world-level calls
  ([#20](https://github.com/francemazzi/worldsim/issues/20)).
- `WorldConfig.responseRepairAttempts`: ask the model again when its response is
  not a valid action. Default 0
  ([#12](https://github.com/francemazzi/worldsim/issues/12)).
- `engine.intervene()` and `interventions[]` in scenarios: a private message, a public
  event or a change of rules, applied once before the agents of its tick decide and
  logged as `intervention:applied`. Plugins can use `onInterventionApplied`. Wrong
  recipients, ticks and rule files make the start fail
  ([#19](https://github.com/francemazzi/worldsim/issues/19),
  [ADR 008](./docs/adr/008-world-interventions.md)).
- `engine.beforeStart()`: work that must finish before tick 1.
- `messageRouting.privateMessageTtlTicks` and `MessageBus.markRead()`: how long a
  private message waits, and how a custom reader confirms it. Messages published
  with `metadata.channel: "direct"` are private too
  ([#14](https://github.com/francemazzi/worldsim/issues/14)).

### Changed

- Every action has an `actionId`, and a control agent's verdict counts only if it
  names it. A missing, repeated or malformed verdict, or a failed evaluation, is
  logged as `action:undecided`; it used to approve the action. Actions nobody
  evaluated have the verdict `not_evaluated`. With several control agents one
  outcome per action is logged, the strictest. The request now ends with the answer
  to fill in, and a verdict written as the text of a function call is read too, as
  `llama3.1` does ([#17](https://github.com/francemazzi/worldsim/issues/17)).
- SMS, call lines, messages from other worlds and direct messages are delivered on the
  next tick and wait until the recipient has read them, instead of ending with the
  tick. Speech is delivered as before
  ([#14](https://github.com/francemazzi/worldsim/issues/14)).
- Only `speak` is heard. `observe`, `perceive`, `finish` and `tool_call` no longer
  reach other agents, and `interact` becomes something to see: a stimulus of the new
  kind `action` on the `sight` channel in perception mode, nothing in legacy mode.
  When an agent uses tools and then speaks or acts, that is a second action of the
  same turn ([#13](https://github.com/francemazzi/worldsim/issues/13),
  [ADR 011](./docs/adr/011-perception-semantics.md)).
- A model response that is not a valid action (empty, truncated or malformed JSON,
  unknown `actionType`, `speak` without text) no longer becomes speech. The agent
  does nothing in that turn and the event log gets an `action:invalid` entry with
  the reason ([#12](https://github.com/francemazzi/worldsim/issues/12)).
- `getInternalState()` and `buildChatContext()` return a copy of the agent state.
  Code that changed the returned object must call `updateInternalState()` instead
  ([#11](https://github.com/francemazzi/worldsim/issues/11)).

### Fixed

- A pause, resume or stop asked for by a control agent takes effect from the next
  tick. Requests made while it evaluated the actions, which is when it makes them,
  were lost. `onAgentStatusChange` hooks finish before the next tick, and each change
  is logged once. A stopped agent leaves the perception engine, the location index,
  its conversation and the message queues
  ([#16](https://github.com/francemazzi/worldsim/issues/16)).
- The `trigger` of a scenario is applied. The scenario loader, the evaluation runner
  and the emergence harness only logged it: no agent read the announcement and the
  rules never changed. Initial relationships are in place before tick 1. In
  `rumor-spread` the rumour now reaches only the bartender, as its text says
  ([#19](https://github.com/francemazzi/worldsim/issues/19)).
- In perception mode who receives a stimulus is decided once, when it is emitted. It
  was recomputed with the current positions, so an agent that walked away lost what it
  had heard and one that arrived later heard it
  ([#15](https://github.com/francemazzi/worldsim/issues/15)).
- Private messages reach the recipient once. With the default concurrency they were
  usually lost, because the bus was cleared before the recipient's next turn. In
  perception mode direct messages were left out of the prompt
  ([#14](https://github.com/francemazzi/worldsim/issues/14)).
- Tool results, among them the text and number of an SMS, are no longer published to
  other agents ([#13](https://github.com/francemazzi/worldsim/issues/13)).
- Tool arguments that are not valid JSON no longer end the agent's turn: the tool is
  not run and the model is told why. `target` and `language` in a response are kept
  in the action metadata ([#12](https://github.com/francemazzi/worldsim/issues/12)).
- Agents no longer share knowledge, beliefs, goals and custom data. Agents created
  without those fields in `initialState` wrote to the same objects, so what one
  learned appeared in the prompts of the others, also across worlds in the same
  process ([#11](https://github.com/francemazzi/worldsim/issues/11)).
- Benchmarks measure the instrumented model again. They replaced a property the
  engine no longer reads, so their results before this version are not valid. A run
  in which an agent fails is now an error, the last tick is measured, and the
  synthetic profile blocks the network
  ([#20](https://github.com/francemazzi/worldsim/issues/20)).

## [1.6.0] - 2026-12-25

**Security release: please update.** It changes some defaults. Check the list
below if you open Studio or the streaming server from another machine, use a
separate web client, send Studio scenarios with their own model or MCP settings,
connect worlds in a federation, or control agents through messages.

### Security

Secure defaults for Studio, the streaming server, control events and federation
([ADR 016](./docs/adr/016-trust-boundaries.md)):

- **Studio and `WorldSimServer` listen on `127.0.0.1`.** To accept other machines
  set `host` and a `token` of at least 16 characters. On the command line use
  `--host` and the `WORLDSIM_STUDIO_TOKEN` variable.
- **Web pages from other origins are refused.** List the ones you use in
  `corsOrigin`. `"*"`, until now the default, requires a token.
- **Scenarios sent to Studio cannot use the host's provider key with another
  address, model or header**, start MCP servers, or read rule files outside the
  folder Studio was started from.
- **Agents are paused, resumed and stopped only through the engine.** Messages to
  `world-engine` on the `MessageBus` are now notifications. If a plugin published
  them to control agents, call `engine.pauseAgent()`, `resumeAgent()` or
  `stopAgent()` instead. A control agent can act on persons, not on other control
  agents.
- **Federated worlds accept messages only from the worlds listed in
  `federation.peers`.** Malformed, repeated and excess envelopes are dropped
  without stopping the run.

### Added

- [`SECURITY.md`](./SECURITY.md): how to report a vulnerability privately.
- `host` and `token` for `studioPlugin` and `WorldSimServer`, `--host` for the
  command line, `peers` and `maxInboundQueue` for federation.
- Studio asks for the token in the page, and loads the Socket.IO client from the
  server itself instead of a public CDN.

### Fixed

- A request with an invalid address no longer ends the Studio process.
- `close()` on Studio and on `WorldSimServer` no longer fails with "Server is not
  running".

## [1.5.1] - 2026-12-24

The changes to needs and rooms below apply only to `interaction.mode: "perception"`.
Legacy mode, the default, is not affected by them.

### Added

- Interaction presets: `realisticInteractionPreset`, `animalInteractionPreset`
  and `officeInteractionPreset`.
- `interaction.sharedVenueLabels` and `createVenueLineOfSightFilter`: agents in
  rooms with different labels do not see or hear each other, except in the
  shared spaces you list.
- `interaction.autoNeedsSatisfier`, `interaction.requireNeedsLoop` and
  `WorldEngine.ensureNeedsSatisfier()` to control how needs recover.
- `structuredNeedsSatisfyRules`: affordance verbs and tool results can satisfy
  needs. `NeedsSatisfierPlugin` includes these rules by default; turn them off
  with `structuredRules: false`.
- CI on every pull request: lint, type checks, unit tests, build, documentation
  checks and a simulation with no API key and no outbound network, on Node 22,
  24 and 26.
- `npm run test:package`, also in CI: installs the packed library in empty
  projects, without optional drivers and with each one on its own.

### Changed

- `NeedsSatisfierPlugin` is registered automatically when agents have needs. Set
  `interaction.autoNeedsSatisfier: false` to keep the previous behaviour.
- An agent with an active need is no longer idle; before, only a critical need
  had this effect. Worlds with needs can make more model calls than in 1.5.0.
- Prompts list the goals that come from active needs and warn about fatigue, and
  fatigue recovers during the agent's sleep cycle.
- `ioredis`, `neo4j-driver`, `pg` and `drizzle-orm` are loaded when a store or
  transport that needs them is created, not when `worldsim` is imported. If one
  is missing, the error says which package to install.

### Fixed

- `import` and `require` of `worldsim` and `worldsim/federation` failed after a
  plain `npm install`, unless all the optional drivers were installed too.
- `worldsim/federation` was published without type declarations, and the types of
  `worldsim` required `ioredis`.
- Documentation examples that did not compile: store imports and constructors,
  `LifeSkillsPlugin` usage, agents without a `name` and the `onAgentAction`
  payload. Dead links now fail the docs build.

## [1.5.0] - 2026-07-13

### Added

- Public `MessageDeliveryReceipt` routing outcomes and the observational
  `onMessageRouted` plugin hook.
- Configurable `messageRouting.unroutablePolicy` with backward-compatible
  `broadcast`, closed-world `drop`, and strict `error` modes.
- Namespaced `AgentAction.metadata.custom` fields for opaque integrator
  correlation metadata.

## [1.4.5] - 2026-07-08

### Fixed

- README Emergence images use GitHub raw URLs so they render on npmjs.com.

## [1.4.4] - 2026-07-02

### Added

- Emergence micro-study overview diagram for the README (`docs/public/emergence-study-overview.png`).
- PNG rendering for Emergence chart assets via `@resvg/resvg-js`.

### Fixed

- Emergence M2 chart title and legend overlapping in the generated SVG.
- README Emergence example image uses PNG so it displays on GitHub.

## [1.4.3] - 2026-07-02

### Added

- Emergence World-inspired cross-vendor integration test (`npm run test:integration:emergence`) with OpenRouter-gated harness and AWI-lite metrics.
- README example chart (M2 safety proxy) with committed SVG/JSON assets and `npm run emergence:chart` / `emergence:chart:render` scripts.
- VitePress documentation site at [francemazzi.github.io/worldsim](https://francemazzi.github.io/worldsim/).
- `.github/CODEOWNERS` for main branch ruleset compliance.

### Changed

- Default Emergence OpenRouter models updated to `google/gemini-2.5-flash` and `anthropic/claude-3-haiku`.
- README slimmed down; detailed guides moved to VitePress.

### Fixed

- VitePress docs images served from `docs/public/`.
- Isolated VitePress install in docs CI workflow.

## [1.4.1] - 2026-06-03

### Changed

- README onboarding clarifications.

## [1.4.0] - 2026-05-06

### Added

- **Realistic simulation primitives** — opt-in perception layer that turns
  agent interactions into a physics-aware pipeline. Activated via the new
  `WorldConfig.interaction` block (`mode: "perception"`):
  - `Stimulus` + `StimulusBus` — every speak and every entity emitter
    (sound, sight, smell, touch, signal, event) becomes a tick-bounded fact
    on a dedicated bus with configurable retention.
  - `PerceptionEngine` — per-channel perception with linear distance
    attenuation, configurable `perceptionFloor`, language gating for
    intelligibility, optional line-of-sight filters.
  - `AttentionPolicy` — multi-factor salience scoring (intensity, novelty,
    needs/goals, relationships, interests, recency) with budget and
    threshold; below threshold the agent is allowed to stay silent.
  - `TopicTracker` — clusters causal chains and co-participation into
    topics so replies stay threaded across ticks.
  - `NeedsTracker` — drives (hunger, fatigue, fear, social…) with decay
    and regen per tick. Built-in `humanBasic` and `animalBasic` templates,
    plus arbitrary custom `NeedsState`. Auto-initialized by
    `WorldBootstrapper` from `AgentConfig.needs` or
    `interaction.defaultNeedsTemplate`.
  - `EntityRegistry` + `AffordanceResolver` — non-agent entities
    (animals, objects, signals) participate in the perception loop and
    expose affordances only when actually perceived. Add via
    `world.addEntity({ id, kind, position, emitters })`.
  - New `"perceive"` action type — passive acknowledgement that the agent
    noticed a stimulus without speaking. Tracked in the simulation report
    as a dedicated bucket in `ActionDistribution.perceive`.
  - Plugin hooks `onStimulusEmit`, `onPerceptDelivered`, `onNeedsTick`.
- New LLM prompt sections in perception mode: `--- PERCEZIONI ---` (ranked
  attended percepts, replacing the legacy "voice" bucket),
  `--- FILO DISCORSIVO ---` (dominant topic context),
  `--- BISOGNI ATTIVI ---` (active needs above their activation threshold).
- `TickContextLoader.isIdle` consults the perception layer: salient
  percepts and critical needs keep tired agents awake.
- New Studio dashboard page **Perception** with live stimuli, open topics,
  ranked percepts and needs bars per agent, refreshed on every tick.
- Read-only Studio API: `/api/perception/{status, stimuli, topics,
  percepts/:agentId, needs/:agentId}`.
- Three new evaluation scenarios using the perception layer:
  `village-realistic`, `enclosure-animals`, `office-floor`. The
  evaluation runner now wires perception scenarios end-to-end (entities,
  needs templates, satisfier plugin) and exposes them via the new
  `npm run eval:realistic` script.
- New `evaluation/compare-perception.ts` runner and
  `npm run eval:compare-perception` script: replays the same scenario in
  legacy and perception modes, then prints a delta table (replyRate,
  causalCoherence, silenceRatio, totalSpeaks, totalTokens).
- New `NeedsSatisfierPlugin` built-in plugin closing the
  decay <-> regen loop: default rules satisfy hunger/thirst/fatigue/social
  on matching agent actions (Italian + English keywords). Integrators can
  pass custom rules and disable defaults via `defaultRules: false`.
- Narrative analyzer is now perception-aware: every `NarrativeReport`
  carries an optional `PerceptionInsights` block (dominant topics,
  silence ratio, critical-need moments) computed by
  `computePerceptionInsights(report)`. The LLM prompt is enriched with
  the same context so the sociologist quote model favours topic-anchored
  exchanges first. `PerceptionMetrics` now also embeds a `topics: []`
  snapshot for downstream consumers.
- New runnable example `examples/realistic-village/` with
  `npm run demo:realistic`: 4 agents across 3 locations, 2 entities
  (bell + fountain), perception mode, default needs template, satisfier
  plugin, studio dashboard.
- Dedicated documentation page `docs/perception.md` covering status,
  mental model, configuration recipes, custom senses/filters, attention
  tuning, satisfier patterns, topics & threading, the studio panel and
  ready-made recipes (village/animal/office). Linked from the README.
- README section "Realistic simulation primitives" and updated skill at
  `.claude/skills/worldsim/SKILL.md`.
- Multi-world federation foundations (Phase 0 of the federation roadmap):
  type vocabulary in `src/federation/`, Zod schemas, `worldId:agentId`
  utilities, and a dedicated `worldsim/federation` sub-export.
- Architectural overview at `docs/federation.md` and ADR
  `docs/adr/001-federation-model.md` covering the asynchronous, namespaced,
  opt-in design.
- Asynchronous cross-world messaging (Phase 1):
  `FederationTransport` interface with `InMemoryFederationTransport` (tests/demos)
  and `RedisFederationTransport` (multi-process Pub/Sub) adapters.
  `FederationBus` orchestrator drains an inbound queue at the start of every
  tick and intercepts outbound messages with a `worldId:agentId` destination.
- New optional `federation` field on `WorldConfig` — wires the local world into
  a federation without changing single-world behaviour when absent.
- Built-in `FederationPlugin` exposing the `send_cross_world_message` agent
  tool (channels `sms` and `email`).
- New plugin hook `onCrossWorldMessage(envelope, direction)` fired on both
  inbound and outbound envelopes; `ConsoleLoggerPlugin` logs cross-world
  traffic in a distinguishable format.
- Demo `npm run demo:federation` (`examples/federation-two-cities/`) showing
  end-to-end async messaging between two worlds with no LLM/Redis required.

### Compatibility notes

- Legacy mode remains the default. Existing worlds that omit
  `WorldConfig.interaction` keep the legacy MessageRouter cascade.
- The perception layer is opt-in via `interaction.mode: "perception"`.
  When `requirePerception: true`, bootstrap now fails fast if person
  agents do not have usable senses or required locations.
- Public package imports are `worldsim` and `worldsim/federation`.
  Deep imports from `worldsim/dist/...` or `worldsim/src/...` are not
  supported as a compatibility contract.
- `resolveLlmEnv()` supports `OPENROUTER_API_KEY`; when both
  `OPENROUTER_API_KEY` and `OPENAI_API_KEY` are present, OpenRouter is
  selected unless an explicit LLM config is passed.

## [1.0.6] - 2026-04-03

### Added

- Studio dashboard with real-time agent visualization.
- CLI for managing simulations, agents, and reports.
- Report generation with Markdown and JSON output.
- Scenario loader for YAML-based evaluation definitions.
- Evaluation scenarios (village economy, social conflict, cooperation).
- Docker Compose support for Redis, Neo4j, and PostgreSQL.

## [1.0.0] - 2026-01-15

### Added

- WorldEngine core simulation loop.
- PersonAgent with LLM-driven personality, memory, and social dynamics.
- ControlAgent for orchestrating multi-agent conversations.
- Plugin system for extending engine behavior.
- Rules engine with declarative condition/action pairs.
- Memory store (in-memory and Redis-backed).
- Graph store (in-memory and Neo4j-backed).
- Real-time streaming via Socket.IO.
- Benchmark suite for latency and throughput measurement.
