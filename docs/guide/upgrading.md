# Upgrading from Older Versions

Legacy simulations remain the default: omitting `interaction` or setting `interaction.mode: "legacy"` keeps the original message routing behavior. The perception layer is opt-in with `interaction.mode: "perception"`.

## From 1.6 to 1.7

- **Agent state is copied.** `getInternalState()` and `buildChatContext()` return snapshots, and `initialState` is copied when the agent is created. To change the state call `updateInternalState()`. Arrays, plain objects, `Date`, `Map` and `Set` are copied at any depth; class instances and functions stay shared.
- **Invalid model responses are not speech.** A response must be a JSON object with a known `actionType`, and `speak` needs a text in `content`. Otherwise other agents see nothing and the event log records `action:invalid` with the reason. Models that often miss the format can be asked again with `responseRepairAttempts` (each attempt is a model call). Mock models in tests must return this format too: `{"actionType": "speak", "content": "Hello"}`.
- **Other agents only notice speech and, in perception mode, physical acts.** `observe`, `perceive`, `finish` and `tool_call` were delivered as if spoken aloud. `interact` is now a stimulus of kind `action` on the `sight` channel, so give agents a `sight` sense if they should see each other act. In legacy mode there is no sight and physical acts are not visible: use `speak`, or switch to perception mode. An agent that uses a tool and then speaks now produces two actions in that turn. See [What others can notice](/perception#what-others-can-notice).
- **Private messages wait for their reader.** An SMS, a call line, a message from another world or one published with `metadata.channel: "direct"` is delivered on the next tick, and stays until the recipient has had a turn. Set `messageRouting.privateMessageTtlTicks` to drop the ones nobody reads. Code that reads the bus itself with `getMessages()` must call `markRead()` or it will get them again. Speech is unchanged.
- **Scenario triggers take effect.** `trigger.announcement` and `trigger.addRules` were only logged. Now every person agent reads the announcement at `atTick` and the rules are in force from that tick, so results of scenarios with a trigger will differ. A trigger after `maxTicks`, a missing rule file or a rule ID already in force makes `start()` fail. The report records the trigger by itself: remove calls to `recordPolicyTrigger()` made for it.
- **Only an explicit verdict approves.** Control agents answer with one verdict per `actionId`. A missing, repeated or malformed verdict is logged as `action:undecided` instead of counting as approval, and actions nobody evaluated (sampling, no hard rules, `observe` and `finish`) carry the verdict `not_evaluated`. Mock control agents must return `[{"actionId": "…", "verdict": "approved"}]`. `evaluateActions()` returns one entry per action with its `actionId`.
- **Control requests work.** A `control_agent` request made at tick N is in force from tick N+1, so agents that a control agent asked to stop will now stop. For `pauseAgent()`, `resumeAgent()` and `stopAgent()` the log has one event (`agent:paused`, `agent:resumed`, `agent:stopped`) and the hook runs once; before, a second `agent:pause` could follow.
- **Blocking is available, not automatic, until 2.0.** With `governance: { mode: "enforce" }` a blocked action has no effect. Without it nothing changes: verdicts are recorded after the action, as before. See [the two modes](/guide/creating-scenarios#governance-watch-or-decide).

## From 1.7 to 1.8

- **Needs grow for every agent, not only for the ones that act.** With `defaultActiveTickRatio`, or while an agent is paused, its needs used to stand still. Lower `decayPerTick` if you had raised it to make up for that. See [Needs](../perception.md#needs-and-the-satisfier-loop).
- **In perception mode agents no longer ask the model at every tick.** With nothing new, no active need and no message, a turn is a passive `perceive` with status `quiet`, and the agent acts on its own initiative after 5 quiet ticks. Set `initiativeInterval: 1` for the previous behaviour. See [Quiet turns](../perception.md#quiet-turns).
- **Studio sends `world:update`, not one socket message per event.** It holds the tick, the events and the changed statuses of a tenth of a second. It replaces the `world:tick`, `agent:action` and `agent:status` messages that Studio sent to every client. Clients that send `subscribe:agent` still get `agent:action` and `agent:status`. `WorldSimServer` is unchanged. See [Large and fast worlds](./studio.md#large-and-fast-worlds).
- **The Studio API answers 404 for an unknown `worldId`.** It used to answer with the last world loaded. A stopped world can still be read. See [Several worlds](./studio.md#several-worlds).
- **The shorter range wins.** When both the stimulus (`rangeKm`) and the sense (`radiusKm`) have a limit, a stimulus reaches the shorter one. The stimulus limit used to replace the sense limit, so a loud source was heard beyond the hearing of the agent. Raise `radiusKm` if agents should hear it from farther away.
- **`senses: []` perceives nothing.** It used to apply `interaction.defaultSenses`. Omit `senses` to get the defaults.
- **Declared languages take effect.** Speech now has the language of its speaker, so agents whose `language` senses share no language perceive a voice without words. They used to understand everything unless the caller set a language.
- **`onPerceptDelivered` gets one percept at a time**, once for each agent and stimulus. It used to get every percept of the tick again at each utterance and turn. A plugin that treats percepts one by one needs no change. One that compares them must use `onPerceptsGathered`, or be registered as `engine.use(gatherPercepts(plugin))`.
- **Messages and stimulus payloads are immutable once published.** Changing one in place throws a `TypeError`, because every recipient reads the same record. Return a copy from the plugin hook instead.
- **`stop()` and `pause()` wait for the current tick**, and a world that has ended cannot start again: `start()` rejects. The end of `maxTicks` and an error now also close MCP and federation connections. Calling `stop()` afterwards does nothing, so `onWorldStop` no longer runs twice.
- **Tokens are counted once.** An answer from the response cache no longer uses tokens, so with `enableResponseCache` budgets last longer. `metrics.totalTokens` and `metrics.estimatedCost` now include the calls of the world itself, and output tokens use `outputPer1k`: the same run can report a different cost.
- **The report measures the end of each tick.** Moods and energy used to be read at the start, so the last tick was missing. Trajectories now begin with tick 0. `shock.pre` and `shock.deltas` can be `null`, when the trigger is at tick 1: check them before you read them. `replyRate` counts only replies of another agent that the model stated, so it is lower than before: do not compare it with earlier reports. See [ReportGeneratorPlugin](../plugins.md#reportgeneratorplugin).
- **Scenarios are checked before they run.** `loadScenario` and Studio now refuse a scenario with duplicate or unknown IDs, missing files or an intervention after the last tick, and list all the problems. `npx worldsim demo` lasts 6 ticks instead of 1, with recorded weather, so it makes more model calls. The evaluation runner gives agents the relationship tools, as Studio already did: results are not comparable with earlier ones. See [Creating your own scenario](./creating-scenarios.md).
- **Tools declare what they do.** Tools without an `effect` still run, with a warning at the start. Declare `"read"`, `"simulated-write"` or `"external"`. An agent that makes the same external call twice in a tick, MCP tools included, now gets the first result again. An MCP call that fails now throws instead of returning `{ error }`. See [Tools that reach outside](../plugins.md#tools-that-reach-outside).
- **Built-in plugins react after the commit.** `NeedsSatisfierPlugin`, `SocketIOStreamPlugin`, `ConsoleLoggerPlugin`, the report and Studio implement `afterCommit` instead of `onAgentAction`. Code that calls `plugin.onAgentAction()` on them must call `plugin.afterCommit()`. They now see the action after every plugin has changed it: with the privacy plugin that is the redacted version, whatever the order of registration. Your own plugins keep working. See [Moving from `onAgentAction`](../plugins.md#moving-from-onagentaction).
- **Trust no longer grows by listening.** Trust rises by 0.1 when the other answers, and it is 0 until then. Before, each tick with a sentence added 0.05. For stores that you keep, run `migrateExposureTrust(graphStore, agentIds)` once. See [What agents think of each other](../architecture.md#what-agents-think-of-each-other).
- **Stores no longer delete a whole database.** `Neo4jGraphStore.clearAll()`, `PgVectorStore.dropTable()` and `PgPersistenceStore.dropTables()` are removed. Give each run a view with `store.scoped({ worldId, runId })` and delete it with `clearScope()`, or with `deleteAgentData()` in `PgPersistenceStore`. To empty a test database, use its own client.
- **A shared database is reported.** The engine warns when a Redis, Neo4j or pgvector store has no scope, because worlds with the same agent names share its data. See [Several worlds or runs on one database](../persistence.md#several-worlds-or-runs-on-one-database).
- **Token budgets hold before the request.** A request that does not fit in what is left is not sent. A budget smaller than one prompt of the agent now means that it never thinks: look for `budget:exhausted` in the log. An agent paused at the hour limit resumes when the hour renews, and `policy: "degrade"` starts at 80% of a limit (`degradeAt`) instead of skipping ticks beyond it.
- **Agents without a position are reported.** In perception mode the engine warns at start about agents that cannot hear or see because they have no `profile.location`. The report counts what they missed in `metrics.perception.missingPositionDrops`.

## Supported public imports

```typescript
import { WorldEngine } from "worldsim";
import { format as formatFederatedAgentId } from "worldsim/federation";
```

CommonJS remains supported:

```javascript
const { WorldEngine } = require("worldsim");
```

Deep imports such as `worldsim/dist/...` or `worldsim/src/...` are not part of the public API and may change between releases.

## From 1.9 to 2.0

Look for what applies to your world:

| If your world | Then |
|---|---|
| has a control agent | its blocked actions no longer take effect. Set `governance: { mode: "observe" }` to only record verdicts |
| is in Italian | set `locale: "it"` |
| uses Redis, Neo4j or pgvector | set `worldId` and pass `store.scoped({ worldId })` |
| has agents with tools | expect more tool calls, with their real effects, from models that used to write them as text |
| loads rules from PDF files | run `npm install pdf-parse` |
| counts on replies in the same tick | raise `maxTicks`: they now come in the next one |
| is part of an experiment with repetitions | give each repetition its own `seed` |
| is read by code that looks for the verdict `approved` | look for `allowed` |

Do not compare results of 2.0 with those of earlier versions: prompts and the delivery of messages have changed. In detail:

- **A control agent now blocks.** In a world with an agent whose `role` is `"control"`, an action that it blocks, or on which it gives no usable verdict, has no effect. Before, verdicts were only recorded. To keep that, set `governance: { mode: "observe" }`. Expect more model calls and longer ticks, because each turn waits for its verdict. Look at the `action:blocked` events of a short run: many with the verdict `undecided` mean that the governance model does not answer in the required format, which happens with some small models: give the control agent another one with its own `llm`. Mock control agents in tests must give a verdict for each action. Worlds without a control agent do not change. See [the two modes](./creating-scenarios.md#governance-watch-or-decide).
- **The verdict `approved` is now `allowed`**, in the event log, in the report and in `evaluateActions()`. Code that compares it needs the new word. An answer of a model that says `approved` is still read as `allowed`.
- **Prompts are in English unless you ask for Italian.** Agents had Italian instructions, tools and tool results in every world. For an Italian world set `locale: "it"`, in the scenario or in `WorldConfig`: its prompts are those of 1.9 with the new word for verdicts and small corrections. Results with English prompts are not comparable with earlier ones. See [the language of the prompts](./creating-scenarios.md#the-language-of-the-prompts). In English:
  - results of the built-in tools have English fields, such as `sent` and `to` instead of `inviato` and `a`, and `error` instead of `errore`. The same holds for their values, such as `relationship_proposed`;
  - `observe_environment` takes `water`, `crops`, `river`, `soil` or `all` as `focus`;
  - `NeedsSatisfierPlugin` reads English words only. With `locale: "it"` it reads both languages, as before.
- **Agents with tools are told to call them.** The prompt used to say that naming a tool is enough, and to answer only with JSON, so some models wrote their calls as text and nothing happened. Expect more tool calls, so more real effects and other results, from the models that did this. Agents without tools read what they read before. See [what was measured](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#the-reminder-in-whole-runs), in Italian only.
- **A database needs a scope.** The engine refuses a Redis, Neo4j or pgvector store that does not say whose data it holds. Before, it only warned, and worlds with the same agent names shared their memories. The error shows the lines to write:
  - set `worldId`, always with the same name, and pass `store.scoped({ worldId })`. Add a `runId` to keep repeated runs apart;
  - move what is already in the database with `adoptUnscoped()`, or the agents start without it. See [several worlds or runs on one database](../persistence.md#several-worlds-or-runs-on-one-database);
  - call `createTable()` of `PgVectorStore` once more if you did it before 1.8;
  - read and write through the same `scoped()` view in your own scripts and in Studio.

  Stores in memory do not change. `PgPersistenceStore` needs a scope only when the other stores have a `runId`.
- **Texts used outside a world are in English.** `plugin.tools` of the built-in plugins, the titles in `RelationshipPlugin.typeRegistry` and the name that `createPhoneAsset()` gives to a phone (`Phone …`) no longer are in Italian. `plugin.toolsIn("it")` gives the Italian tools.
- **What agents do is noticed one tick later.** Speech and acts used to reach whoever had not finished its turn, so with parallel agents almost nobody heard the others, and who did depended on the speed of the model. Now every agent hears in tick N+1 what was said in tick N. See [who hears what](./ticks.md#who-hears-what-and-who-comes-first). Expect:
  - agents that hear more than before, so they talk more, and cost more. Compare a short run before a long one;
  - a reply in the next tick, also with `iterationsPerTick` above 1. Raise `maxTicks` if a scenario counted on replies in the same tick;
  - messages read once. The second iteration of a turn does not show them again, and an agent no longer reads its own announcements;
  - messages that wait for a paused agent. Set `messageRouting.speechTtlTicks` to make speech expire.
- **Agents act one at a time**, in an order drawn from `WorldConfig.seed`, and tools that write wait for every agent to finish thinking. Declare the `effect` of your tools: one without it waits as if it wrote. See [the cost](../scaling.md#the-cost-of-waiting).
- **`validate` can run twice for an action**, so it must have no effects, as its documentation already said.
- **`message:expired` has a `reason`**, `too_old` or `too_many`, and is also logged for speech.
- **Dice fall in the same way in every run with the same `seed`**, also the ones of the life skills. Give each repetition of an experiment its own `WorldConfig.seed`. In your plugins use [`worldRandom()` and `worldNow()`](../plugins.md#chance-and-time).
- **IDs of messages, stimuli, topics, conversations and memories say where they come from**, such as `msg-3-ada-0`, and are the same when a run is repeated. Those of memories start with the `runId`. Do not read a date in them.
- **The journal has format 2.** It also records embeddings, the tools of MCP servers, what comes from other worlds and interventions, which [a replay](./run-journal.md#repeating-a-run) needs. Read the journals of 1.9 with 1.9.
- **Rules in PDF files need `npm install pdf-parse`.** It is no longer installed for everyone, because it was almost half of the installation. Rules in JSON files need nothing.
- **The text of the report is in English.** The `rationale` of an archetype and what `generateNarrative()` writes were in Italian, also for worlds in other languages. So are the tags of its quotes: `tension`, `cooperation`, `doubt`, `support`, `protest` or `general`. Code that compares these texts needs the new ones.
- `MessageBus`: `getMessages()` returns what the agent has not read, instead of everything published in that tick. The option `onPrivateMessageExpired` is now `onMessageExpired`.
- **`npx worldsim demo` runs an office.** The Italian village is now `npx worldsim demo village`, also with `--offline`.

## Migration checklist

1. **Message routing** — If you relied on global broadcast, keep `interaction.mode: "legacy"` (default). Switch to `"perception"` only when you want sensory limits.
2. **Perception mode** — Set `interaction.defaultSenses` and optionally `disableBroadcastFallback: true` for strict physics-aware worlds. See [Perception Layer](/perception).
3. **Groups & gatherings** — From `1.3.x`, wire `groupStore` and `gatheringStore` on `WorldConfig` if you need structured multi-agent events. See [Groups & Gatherings](/guide/groups-and-gatherings).
4. **Federation** — Cross-world messaging is opt-in via `WorldConfig.federation`. See [Federation](/federation).
5. **Closed routing** — Replace patches to internal `MessageRouter` methods with
   `messageRouting.unroutablePolicy: "drop"` or `"error"`. Observe exact
   delivery outcomes through the public `onMessageRouted` plugin hook.
