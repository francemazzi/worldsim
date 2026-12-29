# Creating Your Own Scenario

A WorldSim scenario is just a folder with four ingredients. The group can be a company, a team, a town or a set of AI agents: the format is the same. The simplest way to start is to copy [`examples/office-launch/`](https://github.com/francemazzi/worldsim/tree/main/examples/office-launch), a single file, or [`evaluation/scenarios/water-rationing/`](https://github.com/francemazzi/worldsim/tree/main/evaluation/scenarios/water-rationing), which also has rules.

```
my-scenario/
├── scenario.json          # agents + interventions + timing
├── rules/
│   ├── base-rules.json    # rules active from tick 1
│   └── trigger-rules.json # rules an intervention adds
├── expected.md            # (optional) qualitative rubric for evaluation
└── index.mts              # (optional) runner, to add your own plugins
```

Run it with `npx worldsim run my-scenario/scenario.json`.

## 1. `scenario.json` — the "script"

A declarative file with timing, the interventions, and the cast:

| Field | Purpose |
| --- | --- |
| `name`, `description` | Human-readable identity of the run |
| `maxTicks` | How long the simulation runs (e.g. `30`) |
| `tickIntervalMs` | Wall-clock pause between ticks (`2000` for live demo, `0` for tests) |
| `tickMinutes` | Minutes that pass in the world during a tick (default `1`). See [How long a tick lasts](/guide/ticks#how-long-a-tick-lasts-in-the-world) |
| `interventions[]` | What happens to the world during the run: news, private tips, new rules ([below](#interventions-what-happens-to-the-world)) |
| `agents[]` | The list of actors |
| `rules` | Rule files in force from tick 1: `{ "json": ["./rules/base-rules.json"] }` |
| `initialRelationships[]`, `relationshipTypes[]` | Who already knows whom: `{ "from": "maria", "to": "marco", "type": "mother" }`, and types of your own |
| `entities[]` | Things in the world, each with an `id`, a `kind` and a `state` such as a price or a level |
| `lifeSkills[]` | Groups of tools the agents get, such as `"farming"` |
| `dataSources` | Weather and news tools ([below](#recorded-or-live-data)) |
| `locale` | Language of the built-in prompts, `"en"` or `"it"` ([below](#the-language-of-the-prompts)) |
| `interaction`, `governance` | Settings with the same name in `WorldConfig` |

Relative paths start from the folder of the scenario file, wherever you run it from. The CLI, Studio, the evaluation and the API read the file in the same way, so it is the same experiment everywhere.

Each agent declares its identity and — crucially — its personality:

```jsonc
{
  "id": "maria",
  "role": "person",            // "person" | "control" (governance)
  "name": "Maria Rossi",
  "iterationsPerTick": 2,      // internal LLM reasoning steps per tick
  "systemPrompt": "You are Maria, a 52-year-old farmer, practical and stubborn…",
  "profile": {
    "age": 52,
    "profession": "Farmer",
    "personality": ["practical", "stubborn", "generous"],
    "goals": ["Save the harvest", "Protect the family"],
    "backstory": "…",
    "skills": ["farming", "cooking"]
  }
}
```

The `systemPrompt` is where simulation quality lives: the more specific it is about tone, values and internal conflicts, the longer the agent stays in character across the run.

## 2. `rules/*.json` — the normative fabric

Rules are part of every agent's prompt, in the words you write. A governance agent (`role: "control"`) judges actions by the `hard` ones:

```json
{
  "version": "1.0",
  "name": "Village rules",
  "rules": [
    {
      "id": "rispetto",
      "priority": 1,
      "scope": "all",
      "instruction": "All members must communicate respectfully. Insults are forbidden.",
      "enforcement": "hard"
    }
  ]
}
```

- `scope` — `"all"` (everyone), `"person"` (only human agents), `"control"` (only governance agents).
- `enforcement` — `"hard"` rules are the ones a governance agent judges actions by. What its verdict does depends on the [governance mode](#governance-watch-or-decide). `"soft"` rules are guidance.
- `priority` — lower number = evaluated first.
- `instruction` — free text passed to the ControlAgent as judgement context.

The convention across the existing scenarios is two files: a **base** rulebook loaded from tick 1 (e.g. `community-rules.json`) and one that an intervention adds during the run (e.g. `water-rationing.json`).

### Governance: watch or decide

`governance.mode` says what a verdict does. It is a field of the scenario and of `WorldConfig`. Without it, a world with a governance agent uses `enforce`, and a world without one has nobody to ask: everything happens.

| | `observe` | `enforce` (default with a governance agent) |
|---|---|---|
| When an action is judged | After it has taken effect | Before |
| `blocked` | Logged as `action:blocked`. The others have already heard it | No message, stimulus, memory, relationship or state change, and a tool does not run. Logged once as `action:blocked` |
| `warned` | Logged as `action:warned` | Takes effect, logged as `action:warned`, and the action carries the warning in `governance` |
| No usable verdict | Logged as `action:undecided` | Rejected: `action:blocked` with the verdict `undecided` |
| The agent | Is not told | Reads the reason in its next turn |
| `controlSamplingRate` | Evaluates a part of the actions | Ignored |

```json
"governance": { "mode": "observe" }
```

`observe` is monitoring: it shows how often agents break the rules, and stops nothing. In `enforce` mode:

- `observe` and `finish` affect nobody else and are allowed without asking. So is everything in a world without `hard` rules.
- Each tool call is judged before it runs, except tools that [only read](/plugins#tools-that-reach-outside). MCP tools always count as writes.
- If every governance agent is paused or stopped, the actions they would have judged are rejected.
- Agents take longer per tick, because each turn waits for its verdict, and the governance agent makes more model calls: one per turn that needs a verdict instead of one per tick.
- Some small models rarely answer in the required format, and then nearly everything is rejected. Try your governance model in a short run, and give the agent a model of its own with `llm` if it needs a better one.
- A verdict comes from a model and can be wrong. Write what must always hold as a check in code.

Checks run first, need no model and also work without a governance agent, if you set `mode: "enforce"`:

```ts
import { WorldEngine, type GovernanceCheck } from "worldsim";

const spendingLimit: GovernanceCheck = ({ intent }) => {
  const { toolName, input } = intent.payload as { toolName?: string; input?: { amount?: number } };
  if (toolName === "transfer" && (input?.amount ?? 0) > 100) {
    return { verdict: "blocked", reason: "Transfers are limited to 100" };
  }
};

const world = new WorldEngine({
  llm: { baseURL: "http://localhost:11434/v1", apiKey: "ollama", model: "llama3.1:8b" },
  governance: { mode: "enforce", checks: [spendingLimit] },
});
```

### The language of the prompts

`locale` is a field of the scenario and of `WorldConfig`. It chooses the language of what WorldSim itself writes to the models: the sections of the prompts, the instructions, the descriptions of the built-in tools and their results. It is `"en"` when you leave it out.

```json
"locale": "it"
```

- Your own texts stay as you write them: names, personalities, rules, `systemPrompt`, announcements, tools. Write them in the same language, because agents tend to answer in the language that they read most.
- The names of the fields in a tool result follow the language too: `send_sms` returns `sent` in English and `inviato` in Italian.
- The words by which an act described in free text [satisfies a need](/perception#needs-and-the-satisfier-loop) are those of the chosen language.
- Some reasons are in English in every world, because the same text goes to the event log: why an action was rejected before a governance agent judged it, why an answer could not be read, why a tool failed.
- `locale` does not change Studio or the report, which are in English.

## Interventions — what happens to the world

An intervention is applied once, before the agents of its tick decide:

```json
"interventions": [
  {
    "id": "rationing",
    "atTick": 10,
    "cause": "mayor",
    "publicEvent": { "text": "From today every household may use 50 litres of water a day." },
    "rulesPatch": { "json": ["./rules/water-rationing.json"] }
  },
  {
    "id": "tip",
    "atTick": 12,
    "privateMessage": { "to": ["maria"], "text": "The mayor's garden is still being watered." }
  }
]
```

- `publicEvent` reaches every person agent. With a `channel` (and a `position` for sound, sight, smell and touch) it becomes a stimulus in perception mode, and only agents who can perceive it notice it.
- `privateMessage` reaches the listed agents only.
- `rulesPatch` adds rules (`add`, or `json` files) and removes them by ID (`remove`). The `scope` of a rule decides who gets it.
- `entityState` changes the state of entities, such as a price. No agent is told.

To simulate a price shock, change the price and say separately who knows about it:

```json
"entities": [{ "id": "grain-market", "kind": "venue", "state": { "grainPriceEurPerKg": 0.4 } }],
"interventions": [
  { "id": "shortage", "atTick": 8, "entityState": { "grain-market": { "grainPriceEurPerKg": 0.8 } } },
  { "id": "rumour", "atTick": 8, "privateMessage": { "to": ["maria"], "text": "Grain costs twice as much today." } }
]
```

Something that runs out has a `quantity` and an affordance that `consumes` it. Agents then use it with the `use_entity` tool, which fails when nothing is left ([details](/plugins#finiteresourcesplugin)):

```json
"entities": [{ "id": "well", "kind": "object", "state": { "quantity": 40 }, "affordances": [{ "verb": "drink", "consumes": 1 }] }]
```

The event log keeps the values before and after. An agent does not see the state of an entity by itself: give it a tool that reads `engine.getEntity(id)`, or a message.

An unknown recipient or entity, a tick after `maxTicks` or a rule file that cannot be loaded makes `start()` fail before the first tick. The event log gets `intervention:applied` with the recipients once the effects have taken place; the text of a private message is not logged. Adding or removing agents is not supported yet.

`trigger: { atTick, announcement, addRules }` is the older form: a public event and new rules at one tick. In code, call `world.intervene({ ... })`, before or during the run.

## 3. `expected.md` — the qualitative rubric (optional)

Not required to run the simulation, but essential when you want to *judge* its output. It lists, per agent, what the run should look like, the expected dynamics over time, and the failure modes that signal a broken scenario. Together with [`evaluation/criteria.md`](https://github.com/francemazzi/worldsim/blob/main/evaluation/criteria.md) it forms the rubric used to score simulation reports.

## 4. `index.mts` — the runner

`npx worldsim run` needs no code. Write a runner to add your own plugins or to use the report:

```typescript
import { compileScenarioFile, createScenario, resolveLlmEnv, studioPlugin } from "worldsim";

const llm = resolveLlmEnv();
if (!llm) throw new Error("Set OPENAI_API_KEY or OPENROUTER_API_KEY");

const plan = compileScenarioFile("my-scenario/scenario.json");
const demo = createScenario(plan, llm);

demo.engine.use(studioPlugin({ engine: demo.engine, port: 4400, open: true }));

await demo.engine.start();
console.log(demo.getReport()?.shock);
```

`compileScenarioFile` checks the file and lists every problem it finds: unknown or duplicate IDs, missing files, an intervention after the last tick. It returns a plan with absolute paths, defaults and interventions in order. `createScenario` builds the world with the console logger, the report and the plugins the scenario asks for. `engine` in its options takes settings that are not part of the experiment, such as `maxConcurrentAgents`.

For a scenario built in code use `compileScenario(scenario, { baseDir })`. `validate: false` skips the checks on IDs, ticks and files.

### Recorded or live data

A scenario that asks for the current weather is a different experiment every day. Add a `recording`, a file with an answer of Open-Meteo:

```json
"dataSources": {
  "weather": { "provider": "open-meteo", "latitude": 43.77, "longitude": 11.25, "recording": "./data/weather.json" }
}
```

`--live-data`, or `liveData: true` in `createScenario`, ignores the recording. [`examples/community-demo`](https://github.com/francemazzi/worldsim/tree/main/examples/community-demo) has one.

The report builds its `shock` section (pre/post stats, deltas, `recoveryTicks`) around the last intervention that was applied.

## Optional building blocks

Add these only when the scenario needs them:

| If you want... | Add |
| --- | --- |
| Phones / SMS / calls between agents | `PhonePlugin` + `InMemoryAssetStore` + `createPhoneAsset` |
| Physical movement across the world | `MovementPlugin` + `LocationIndex` + `MovementPolicy` |
| Realistic perception (senses, attention, topics, needs) | `interaction: { mode: "perception", defaultSenses: [...] }` on `WorldConfig` (see [Perception Layer](/perception)) |
| Non-agent entities (animals, objects, signals) | `world.addEntity({ id, kind, position, emitters })` (requires `interaction.mode === "perception"`) |
| Things that run out, such as water in a well | `FiniteResourcesPlugin` and `consumes` on an affordance ([details](/plugins#finiteresourcesplugin)) |
| Money, prices, trades and production | `EconomyPlugin` ([details](/plugins#economyplugin)) |
| Who believes what, how strongly and from whom | `BeliefsPlugin` ([details](/plugins#beliefsplugin)) |
| Vital skills (farming, cooking…) | `LifeSkillsPlugin([...])` |
| Real-world tools (weather, environment) | `RealWorldToolsPlugin({ dataSources })` |
| Live dashboard in the browser | `studioPlugin({ engine, port: 4400 })` |
| Final report + sociological analysis | `reportGeneratorPlugin({ engine })` |
| Shock analysis in the report | An intervention, or `report.recordPolicyTrigger(tick, msg)` for a change you make yourself |
| Reproducible evaluation | Drop the scenario under `evaluation/scenarios/<name>/` and run `run-evaluation.ts` |

## What you get at the end

`reportGeneratorPlugin` produces a `SimulationReport` — fully JSON-serializable, consumable from the Studio dashboard and exportable to CSV — with:

- `summary`, `timeline`, per-agent trajectories (`mood`, `energy`, status changes).
- `relationships[]` with initial/final strength and per-tick snapshots.
- `metrics` (speaks, observations, tool calls, tokens, cost).
- `network` — degree / betweenness / eigenvector centrality, density over time, communities, reciprocity, homophily.
- `dialogue` — who-talks-to-whom matrix, voice Gini, response rate, message-length stats.
- `shock` (when an intervention was applied or `recordPolicyTrigger` was called) — pre/post windows, deltas, `recoveryTicks`.
- `archetypes` — each agent classified as `compliant | skeptic | resistant | apathetic` with rationale, plus emotional contagion and mood variance per tick.
- `narrative` (opt-in, LLM cost) — global story arc, per-agent arcs, emblematic quotes. Triggered via `POST /api/reports/:runId/narrative`.

## Recommended workflow

1. **Copy a template** — duplicate `evaluation/scenarios/water-rationing/` as `evaluation/scenarios/my-case/`.
2. **Rewrite `scenario.json`** with at least 3 personalities in *tension* (otherwise "immediate consensus" kills the narrative).
3. **Define the rules**: a few soft rules as baseline + one hard rule as the trigger shock.
4. **Write `expected.md`** — even just for yourself, it makes it obvious when a run is broken.
5. **Run it live** with `tickIntervalMs: 2000` and the Studio dashboard to watch dynamics unfold.
6. **Run it headless** (`tickIntervalMs: 0`) and compare `evaluation/results/<name>.json` against `expected.md` using [`criteria.md`](https://github.com/francemazzi/worldsim/blob/main/evaluation/criteria.md).
7. **Iterate on the system prompts** — ~90% of simulation quality comes from prompt specificity and the clarity of the trigger announcement.

## Common pitfalls to avoid

- **Homogeneous cast** → vary age, profession, personality, goals. The `network.homophily` score in the report will flag this.
- **Ignored trigger** → the announcement must be explicit and at least one rule needs `enforcement: "hard"` with a governance agent (`role: "control"`). With `mode: "observe"` it only records what breaks the rule.
- **Monologues** → give agents backstories that *connect* them, and prompt them to address others by name.
- **Language drift** → set [`locale`](#the-language-of-the-prompts) to the language of the scenario if WorldSim has it. For any other language, insist in the prompt: "always respond in the scenario language".
- **No narrative arc** → 30 ticks with a mid-run trigger is the minimum to get pre/reaction/coalition/resolution; below 15 ticks everything collapses.

## Related guides

- [Simulation Time (Ticks)](/guide/ticks) — how tick scheduling and triggers work
- [Example Scenarios](/guide/example-scenarios) — ready-made scenarios to study
- [Studio Dashboard](/guide/studio) — watch your scenario live
