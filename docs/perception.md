# Realistic simulation primitives (Perception layer)

WorldSim ships a physics-aware perception layer that turns the legacy
"everybody hears everybody" `MessageBus` cascade into a chain of
**Stimulus → Perception → Attention → Topic → Needs → Affordance**
steps. Agents only see what their senses can pick up, attention decides
what is worth reacting to, and the topic tracker keeps conversations
threaded.

The whole layer is opt-in. A `WorldEngine` constructed without an
`interaction` field keeps the legacy routing.

## Status

| Phase | Topic                                                    | Status       |
|-------|----------------------------------------------------------|--------------|
| 0     | Type vocabulary (`Stimulus`, `Percept`, `Need`, `Entity`)| Complete     |
| 1     | `StimulusBus` + `PerceptionEngine`                       | Complete     |
| 2     | `AttentionPolicy` (salience, budget, threshold)          | Complete     |
| 3     | `TopicTracker` (causal threading)                        | Complete     |
| 4     | `NeedsTracker` and prompt integration                    | Complete     |
| 5     | `Entity` + `AffordanceResolver`                          | Complete     |
| 6     | Wiring through `MessageRouter`, `PersonAgent`, reports   | Complete     |
| 7     | Studio dashboard panel + REST API                        | Complete     |

The closing companion features — `NeedsSatisfierPlugin`, perception-aware
narrative analyzer, evaluation comparison runner — are documented below.

## Mental model

```mermaid
flowchart LR
  Agent[Agent.tick] -->|speak / event| Bus[StimulusBus]
  Entity[Entity emitter] --> Bus
  World[World event] --> Bus
  Bus --> Engine[PerceptionEngine]
  Engine -->|Percept| Att[AttentionPolicy]
  Att -->|RankedPercept| Prompt[ProfilePromptBuilder]
  Prompt --> LLM
  LLM --> Action[AgentAction]
  Action --> Sat[NeedsSatisfierPlugin]
  Sat --> Needs[NeedsTracker]
  Needs --> Att
  Bus --> Topic[TopicTracker]
  Topic --> Prompt
```

Each tick:

1. The `TickOrchestrator` rolls the `StimulusBus` forward (`newTick`),
   then asks each `Entity` to emit its passive stimuli (a bell rings,
   the weather shifts, a fountain murmurs).
2. Active agents publish their action through the `MessageRouter`. In
   perception mode observable actions become a `Stimulus` on the
   `StimulusBus` instead of being broadcast to everyone (see
   [What others can notice](#what-others-can-notice)).
3. When a stimulus is emitted, the `PerceptionEngine` decides who receives
   it: channel match, distance, sensitivity, intelligibility, optional
   `PerceptionFilter`s. The result is recorded and does not change if agents
   move later. Activation, prompts and Studio all read it.
4. The `AttentionPolicy` ranks the surviving `Percept`s by salience
   (intensity, novelty, needs, goals, interests, relationships). Anything
   below threshold is silently dropped — the agent is not even prompted.
5. The `TopicTracker` clusters stimuli into open topics so the prompt can
   say "you are responding inside topic Y started by Maria".
6. The `NeedsTracker` decays/regenerates needs and feeds the result back
   into the prompt and the salience function.

## What others can notice

| Action | Perception mode | Legacy mode |
|---|---|---|
| `speak` | `speech` stimulus on `sound`, plus a message to those who heard it | message to the resolved audience |
| `interact` | `action` stimulus on `sight`, with the description of the act | nothing: there is no sight in this mode |
| `tool_call`, `observe`, `perceive`, `finish` | nothing | nothing |

Tool results go back to the caller only. If the agent then speaks or acts, that is
recorded as a second action of the same turn and follows the table. Plugins,
reports and control agents still receive every action
([ADR 011](./adr/011-perception-semantics.md)).

Agents need a `sight` sense to see physical acts.

## Configuration

The full config surface lives on
[`InteractionConfig`](../src/types/WorldTypes.ts):

```ts
interaction: {
  mode: "perception",            // "legacy" (default) | "perception"
  disableBroadcastFallback: true, // drop unheard stimuli instead of broadcast
  requirePerception: false,      // throw at bootstrap if perception cannot run
  defaultSenses: [               // applied to agents without their own
    { channel: "sound", radiusKm: 0.05 },
    { channel: "sight", radiusKm: 0.03 },
    { channel: "language", languages: ["it"] },
  ],
  stimulusRetentionTicks: 2,     // current + previous tick by default; what agents do is noticed from the next tick
  topicWindowTicks: 5,           // idle ticks before a topic is closed
  defaultNeedsTemplate: "humanBasic", // "humanBasic" | "animalBasic" | "none"
}
```

### Recipes

**Legacy (default).** Omit `interaction` entirely. Backward compatible.

**Hard perception.** Disable broadcast and require perception:

```ts
interaction: {
  mode: "perception",
  disableBroadcastFallback: true,
  requirePerception: true,
}
```

**Perception with default needs.** Apply `humanBasic` needs to every
agent that does not declare its own:

```ts
interaction: {
  mode: "perception",
  defaultNeedsTemplate: "humanBasic",
  defaultSenses: [
    { channel: "sound", radiusKm: 0.05 },
    { channel: "language", languages: ["it"] },
  ],
}
```

## Authoring custom senses

`SenseConfig` is per channel. Agents typically declare one entry per
channel they have access to:

```ts
engine.addAgent({
  id: "buddy",
  role: "person",
  name: "Buddy",
  senses: [
    { channel: "sound", radiusKm: 0.2, sensitivity: 1.4 },
    { channel: "smell", radiusKm: 0.5 },
    { channel: "sight", radiusKm: 0.05 },
  ],
});
```

Knobs:

- `radiusKm` — maximum distance the agent can pick up the stimulus on
  this channel. If the stimulus has a `rangeKm` too, the shorter one
  applies. Ignored for `signal`, `event`, and `language`, which bypass
  physics.
- `sensitivity` — multiplier on incoming intensity (`0.6` for
  hard-of-hearing, `1.5` for a guard dog).
- `perceptionFloor` — stimuli arriving below this perceived intensity
  are dropped before attention. Useful for noisy worlds.
- `languages` (BCP-47) on the `language` channel — controls
  intelligibility of `speech` payloads. Without a matching language the
  agent perceives a generic "voice" (`intelligibility: 0`). See
  [Languages](#languages).
- `occlusionAware` — a flag for your own `PerceptionFilter`s. The engine
  does not read it.

Omitting `senses` applies `defaultSenses`. `senses: []` is a choice: the
agent perceives nothing.

### Languages

The language of an utterance is the one stated by the action
(`metadata.language`, a BCP-47 code), else the first language in the
speaker's `language` sense. With neither, every agent with a `language` sense
understands it. Only the language counts: `en` and `en-GB` match.

An agent that does not understand notices a voice, who it comes from, how far
and how loud. The words, tags and topic never reach its prompt or the
salience score, so the speech can attract attention by volume but not by
meaning. A topic lists only the participants the agent has heard and
understood.

### Positions and walls

`sound`, `sight`, `smell` and `touch` need a position for both the source and
the perceiver (`profile.location.current`, else `home`). An agent without one
perceives nothing on those channels: the engine warns at start, and refuses
to start with `requirePerception: true`.

Setting `interaction.sharedVenueLabels` puts walls between venues: agents with
different `location.label`s neither hear nor see each other, however close,
unless one of the labels is listed as shared. `officeInteractionPreset` sets
it. `GET /api/perception/status` in the Studio shows whether walls are active.

### Why nobody heard it

The report counts every perceiver that missed a stimulus, by reason, in
`metrics.perception.dropsByReason`:

| Reason | Meaning |
|---|---|
| `no_matching_sense` | The perceiver has no sense for that channel |
| `no_location`, `no_source_location` | The perceiver or the source has no position |
| `out_of_range` | Too far for the stimulus or for the sense |
| `below_floor` | Weaker than `perceptionFloor` |
| `filtered` | Removed by a wall or by your `PerceptionFilter` |

`missingPositionDrops` sums the two position reasons. If it is above 0 the
silence comes from missing configuration, not from the simulation. The counts
cover the whole run.

## Authoring `PerceptionFilter`s

A `PerceptionFilter` is a pure predicate `(percept, agentId) => boolean`.
The engine applies every registered filter after perception but before
attention scoring. Use it for world-specific rules:

```ts
engine
  .getPerceptionEngine()
  .addFilter((percept, agentId) => {
    if (percept.via !== "sight") return true;
    return hasLineOfSight(agentId, percept.stimulus);
  });
```

Plugin authors can also use the public hook surface:

- `onStimulusEmit` transforms or cancels a stimulus before it reaches the
  `StimulusBus`.
- `onPerceptDelivered` transforms or drops one percept. It runs once for each
  agent and stimulus, and decides who receives it.
- `onPerceptsGathered` transforms or filters all the percepts of an agent's turn
  together, before attention scoring. It does not change who received them. Wrap
  a plugin in `gatherPercepts(plugin)` to run its `onPerceptDelivered` this way.
- `onNeedsTick` transforms a needs state after the tracker's tick update.

## Tuning attention

`AttentionConfig` lives on the agent. The salience score is a weighted
average implemented in
[`AttentionPolicy.combine`](../src/perception/AttentionPolicy.ts):

| Component         | Default weight | Boost via                                 |
|-------------------|----------------|-------------------------------------------|
| intensity         | 0.25           | stimulus intensity, sensitivity           |
| novelty           | 0.10           | not in `recentPerceptStimulusIds`         |
| needRelevance     | 0.20           | `needs.tags` ↔ stimulus tags, `needWeight`|
| goalRelevance     | 0.15           | `internalState.goals` ↔ payload text      |
| interestMatch     | 0.20           | `attention.interests` ↔ tags or text      |
| relationshipBoost | 0.05           | `relationshipWeight` × graph strength     |
| recency           | 0.05           | linear decay over 5 ticks                 |

Practical tuning:

- **Distractibility** (`0..1`) shifts the threshold *down*. Set higher
  for nervous animals, lower for focused experts.
- **Budget** (default `8`) caps the number of percepts that reach the
  prompt — useful at scale to keep token usage bounded.
- **Threshold** (default `0.1`) determines when the agent stays silent.
  When zero is reached the engine emits a passive `perceive` action
  (energy cost `0`, no LLM call).

## Quiet turns

In perception mode an agent asks the model only when it has something to decide. A turn costs no
model call, and loads no memories or tools, unless one of these is true:

- it attends to a percept it has not attended to before;
- it has a private message, such as an SMS, or it is its turn in a conversation;
- one of its needs is active;
- one of its actions was rejected, or the rules have changed;
- it has been quiet for `initiativeInterval` ticks. It then acts on its own initiative, so that a
  silent village can start talking again. An agent always thinks at its first turn;
- it has `alwaysThink: true`.

In a quiet turn the agent does a passive `perceive` with status `quiet`. The report counts the turns
without a model call in `metrics.quietTurns`. There are no plans yet, so initiative is the only
thing that comes due with time.

```ts
const engine = new WorldEngine({
  llm,
  interaction: { mode: "perception" },
  initiativeInterval: 5, // The default. 1 makes every agent think at every tick.
});
engine.addAgent({ id: "guard", role: "person", name: "Guard", initiativeInterval: 1 });
```

A plugin with `onPerceptsGathered` runs for every agent at every tick, because it may add percepts.
Without perception mode the default is 1: speech reaches only the agents that act later in the same
tick, so one that skips its turn could miss it.

### Why 5

| Scenario | Interval | Model calls | Turns that asked the model | Times someone spoke | Repeated speech | Longest silence |
|---|---|---|---|---|---|---|
| `village-realistic` | 1 | 87 | 46 of 46 | 23 | 19 | 1 ticks |
| `village-realistic` | 3 | 58 | 29 of 46 | 16 | 12 | 3 ticks |
| `village-realistic` | 5 | 24 | 13 of 46 | 6 | 2 | 5 ticks |
| `village-realistic` | 8 | 27 | 15 of 48 | 6 | 2 | 7 ticks |
| `enclosure-animals` | 1 | 85 | 47 of 47 | 33 | 29 | 0 ticks |
| `enclosure-animals` | 3 | 68 | 33 of 43 | 25 | 21 | 0 ticks |
| `enclosure-animals` | 5 | 76 | 38 of 45 | 29 | 25 | 0 ticks |
| `enclosure-animals` | 8 | 70 | 36 of 47 | 30 | 27 | 0 ticks |
| `office-floor` | 1 | 138 | 72 of 72 | 60 | 54 | 0 ticks |
| `office-floor` | 3 | 105 | 55 of 70 | 46 | 40 | 0 ticks |
| `office-floor` | 5 | 133 | 70 of 71 | 58 | 52 | 0 ticks |
| `office-floor` | 8 | 96 | 51 of 72 | 40 | 34 | 0 ticks |

12 ticks, one run per row on 2026-12-28 with `llama3.1:8b` on a local Ollama, not repeated:
`npx tsx evaluation/measure-initiative.ts --intervals=1,3,5,8 --ticks=12`. "Repeated speech" counts
sentences an agent had already said word for word.

In the village, where not everybody hears everybody, 5 asked the model for 13 turns of 46 instead of
all of them. Much of what went missing was repetition, but there was also less talk: 6 times instead
of 23, though all the agents still spoke. 8 did not save more, and silences were longer.

In the other two scenarios there is nearly always something new to hear, so agents stay awake. The
numbers do not follow the interval, and with one run per row the effect cannot be told from chance.

The default is therefore backed by one scenario. Lower it if your agents seem too passive, and
measure your own.

## Topics & threading

The `TopicTracker` clusters stimuli using four heuristics, in order:

1. Explicit `stimulus.topicId`.
2. Causal chain via `stimulus.causedByStimulusId`.
3. Co-participation: same source already speaking inside an open topic
   within the active window.
4. Optional `classify(stim, openTopics)` callback — useful for embedding
   similarity classifiers (Phase 7+).

Idle topics expire after `topicWindowTicks` ticks. The Studio dashboard
shows live topics, their participants and stimulus count.

When a `speak` action carries `metadata.topicId`, `metadata.inResponseTo`
or `metadata.intensity`, the `MessageRouter` propagates them through to
the resulting `Stimulus`. If the LLM omits topic metadata while replying
to an attended percept, `PersonAgent` infers `topicId` and
`inResponseTo` from the dominant percept, and sets
`metadata.inResponseToInferred`. An inferred link says what the agent was
attending to, not that it answered: the report counts it apart.

## Affordances

Entities may declare affordances such as `eat`, `sit`, `ride`, `open`.
When an entity is perceived, `AffordanceResolver` exposes those actions
to the agent prompt under `--- AZIONI DISPONIBILI ---`. The engine only
surfaces possibilities; plugins still own side effects and validation.
For things that run out, see
[`FiniteResourcesPlugin`](./plugins.md#finiteresourcesplugin).

## Needs and the satisfier loop

`NeedsTracker` changes each `Need.value` at every tick, for every agent in the
world: active, skipped by a schedule or the active ratio, or paused. The real
time between ticks and the speed of the model do not matter. Without a satisfier,
agents drift towards their critical thresholds and never recover. The
built-in [`NeedsSatisfierPlugin`](../src/plugins/built-in/NeedsSatisfierPlugin.ts)
closes the loop:

```ts
import { NeedsSatisfierPlugin } from "worldsim";

engine.use(new NeedsSatisfierPlugin());
```

Default rules. The words are those of the [language of the world](./guide/creating-scenarios.md#the-language-of-the-prompts): English, or Italian and English with `locale: "it"`:

| Match                                                 | Effect                |
|-------------------------------------------------------|-----------------------|
| `interact` payload mentions `eat`/`food`/`lunch`     | `satisfy("hunger", 0.3)` |
| `interact` payload mentions `drink`/`water`/`tea`     | `satisfy("thirst", 0.3)` |
| `interact` payload mentions `rest`/`sleep`/`nap`     | `satisfy("fatigue", 0.3)` |
| `finish` or `observe` with `internalState.energy < 30`| `satisfy("fatigue", 0.2)` |
| `speak` inside a topic with ≥ 2 participants          | `satisfy("social", 0.1)` |

Structured data comes before keywords: an `affordanceVerb`, `verb` or `action`
such as `drink` or `sleep`, and tool results, including those in the
`toolResults` array of a `tool_call`.

One action satisfies each need at most once. Rules are tried in this order, and
the first one that satisfies a need wins:

1. your own `rules`, in the order you list them;
2. structured rules;
3. the keyword rules above.

A custom rule that calls `satisfy(needId, 0)` switches the built-in effect off
for the actions it matches. During the sleep hours of `schedule.sleepCycle`,
fatigue also drops by 0.02 per tick of one minute. An agent that is inactive for another
reason, such as its quota or a cooldown, is awake and does not recover.

You can replace the defaults with your own:

```ts
engine.use(new NeedsSatisfierPlugin({
  defaultRules: false,
  rules: [
    {
      id: "pet",
      match: (a) => a.actionType === "interact"
        && /accarezz/i.test(JSON.stringify(a.payload)),
      apply: (_a, satisfy) => satisfy("social", 0.4),
    },
  ],
}));
```

## Studio dashboard

The Studio plugin exposes a *Perception* sidebar item with live data
served by these endpoints:

| Method | Path                              | Purpose                              |
|--------|-----------------------------------|--------------------------------------|
| GET    | `/api/perception/status`          | Mode, default senses, topic window   |
| GET    | `/api/perception/stimuli`         | Stimuli emitted on the current tick  |
| GET    | `/api/perception/topics`          | Open topics + participants           |
| GET    | `/api/perception/percepts/:agent` | What this agent is currently hearing |
| GET    | `/api/perception/needs/:agent`    | Need values, active/critical flags   |

The page auto-refreshes when the simulation ticks and exposes a quick
"What is each agent attending to right now?" view that is invaluable
when debugging silence or off-topic replies.

## Reports & narrative

The `ReportGeneratorPlugin` extends `SimulationMetrics` with a
`perception` block. Its totals cover the whole run, however many ticks the
`StimulusBus` keeps:

| Metric | What it counts |
|--------|----------------|
| `totalStimuli`, `stimuliByKind`, `stimuliByChannel` | Stimuli published, whoever perceived them |
| `totalTopics`, `avgStimuliPerTopic`, `avgParticipantsPerTopic` | Topics opened during the run. A topic can be a monologue |
| `messages` | Messages spoken by agents |
| `links.explicit` | Messages where the model named the stimulus it responds to |
| `links.inferred` | Messages where it named none and the engine used the dominant percept |
| `links.verified` | Explicit links to a stimulus that the speaker had received |
| `referenceRate` | Share of messages with a link, explicit or inferred |
| `replyRate` | Share of messages that got a reply: a message of another agent with a verified link to it |

A model that never names what it responds to has a `replyRate` of 0, even if
its answers fit: read it next to `links`. No metric judges if a reply is
relevant. `causalCoherence` is the old name of `referenceRate`. The
`NarrativeAnalyzer` (when enabled) builds a `PerceptionInsights` block
in the `NarrativeReport` summarising dominant topics, silence ratio and
critical-need moments — see
[`src/analysis/narrative.ts`](../src/analysis/narrative.ts).

## Recipes by scenario family

### Human community (village, office, family)

```ts
interaction: {
  mode: "perception",
  defaultNeedsTemplate: "humanBasic",
  defaultSenses: [
    { channel: "sound", radiusKm: 0.05 },
    { channel: "sight", radiusKm: 0.03 },
    { channel: "language", languages: ["it"] },
  ],
  topicWindowTicks: 5,
}
```

Use entities for shared landmarks (church bell, fountain, coffee
machine) and register `NeedsSatisfierPlugin` to close the loop.

### Animal enclosure

```ts
interaction: {
  mode: "perception",
  defaultNeedsTemplate: "animalBasic",
  defaultSenses: [
    { channel: "sound", radiusKm: 0.2 },
    { channel: "smell", radiusKm: 0.5 },
    { channel: "sight", radiusKm: 0.05 },
  ],
  topicWindowTicks: 3,
}
```

Drop the `language` sense; agents communicate through `sound` and
`smell` only. Add an entity per food/water source with a `smell`
emitter so hungry animals can detect it.

### Office floor / signal-driven

```ts
interaction: {
  mode: "perception",
  defaultSenses: [
    { channel: "sound", radiusKm: 0.01 },
    { channel: "language", languages: ["it"] },
    { channel: "signal" },
    { channel: "event" },
  ],
}
```

`signal` and `event` bypass physics — perfect for chat messages, push
notifications, broadcast announcements. Combine with a tiny `sound`
radius so face-to-face conversations stay local.

## Further reading

- [Architecture overview](./architecture.md)
- [Plugin authoring](./plugins.md)
- [Evaluation scenarios](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md)
- [`examples/realistic-village/`](https://github.com/francemazzi/worldsim/tree/main/examples/realistic-village)
