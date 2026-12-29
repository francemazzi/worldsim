# Recording a Run

The event log keeps the latest events in memory. A journal keeps all of them in files, with the prompts, answers and changes that explain them:

```ts
import { JournalReader, WorldEngine } from "worldsim";

const engine = new WorldEngine({
  worldId: "village",
  maxTicks: 20,
  llm: { baseURL: "https://api.openai.com/v1", apiKey: process.env.OPENAI_API_KEY!, model: "gpt-4o-mini" },
  journal: { directory: "./runs" },
});
// Add the agents here.
await engine.start();

const journal = await JournalReader.open(`./runs/${engine.getRunId()}`);
console.log(journal.manifest.engineVersion, journal.manifest.config);
for await (const entry of journal.entries()) {
  if (entry.type === "model:call") console.log(entry.tick, entry.subject, entry.content?.["answer"]);
}
if (!journal.complete) console.log("The run was interrupted.");
```

Every run has a `runId`, with or without a journal. The engine makes one, or takes yours from `WorldConfig.runId`. Studio shows the same one.

## The files

A run writes a folder named after its `runId`, readable only by your user. A second run with the same `runId` is refused.

- `manifest.json`: version of the engine, [language](./creating-scenarios.md#the-language-of-the-prompts) and version of the built-in prompts, whether verdicts block or are only recorded (`governanceMode`), settings of the world and of the agents, plugins with their versions, and what the journal does not record. The version of the engine is also the version of the built-in prompts and plugins.
- `journal.jsonl`: one entry per line.

| Entry | What it tells |
|---|---|
| `run:start`, `run:end` | The limits of the run. The end says if it was `completed`, `stopped` or `failed` |
| `tick:start`, `tick:end` | The limits of a tick |
| `rules` | The rules in force, at the start and after a change |
| `model:call` | The request, its settings, the answer or the error, tokens and duration. Also the calls answered by the cache |
| `world:order` | Who acted first, each time that several agents were about to act |
| `tool:definition`, `tool:call` | What models are told about a tool, once, and each call with its input and result |
| `mcp:tools` | The tools that an MCP server offered to an agent |
| `embedding` | A text sent to the embedding model, and its vector |
| `arrival` | A message from another world, in the tick in which it came in |
| `departure` | A message to another world. It leaves when the tick is over and written |
| `intervention` | An intervention when it is applied, with its rules read from their files |
| `message` | A message for one recipient. A sentence with many hearers is written once, and the others point to it with `sameContentAs` |
| `stimulus` | Something that could be perceived, whose senses it reached, and why it missed the others who were near (`missedBy`) |
| `turn` | What entered the prompt of an agent, by ID, and what its attention or a plugin left out |
| `event` | An entry of the event log: actions, verdicts, interventions, changes of status |
| `agent:state`, `entity:state` | What changed since the last entry of the same agent or entity |
| `relationships` | The relationships that changed or ended |

`seq` counts the entries without gaps, in the order in which things happened. `id` is logical, such as `3/maria/model:call/0`: tick, subject, type, count. It does not depend on which agent was faster. `at` is the clock of the computer and nothing depends on it.

Entries are written while the run goes on, and each tick waits for them. If the file cannot be written the run stops with an error, because a journal with a hole explains nothing. After a crash the last line can be cut: the reader gives all the entries before it and sets `truncated`. An entry that is missing or damaged in the middle is an error.

## Personal data and credentials

A full journal holds everything agents read and wrote. Choose who can read the folder and when to delete it: the engine does not delete journals.

With `journal: { directory, content: "none" }` the files say who did what and when, without texts and values. Every entry lists what it leaves out under `omitted`. This is the default in a world with `privacy`. IDs are always written, so do not use personal data as the ID of an agent.

API keys, headers, MCP environments and arguments, and the credentials in addresses are removed from the manifest. If one of these values appears again in another text, for example in the error of a provider, it is replaced by `[removed]`. A credential shorter than 8 characters, or one that reaches a prompt or a tool in another way, is not recognised.

## Repeating a run

`replay` runs the world again with the recorded answers. No model, embedding, external tool, MCP server or other world is called, so it costs nothing and works offline:

```ts no-check
const engine = new WorldEngine({
  ...sameSettings,
  replay: { from: "./runs/first" },
});
addTheSameAgentsAndPlugins(engine);
await engine.start();
```

The engine does not restore a saved state. It does everything again: prompts are built, tools that act on the simulated world run, rules are checked, and the dice of the recorded run fall in the same way. So your program must build the same world. Each prompt, tool call and change of state is compared with the recording, and the first difference ends the run with a `ReplayMismatchError`:

```text
The replay differs from the recording at tick 1, for "ada": the model is asked something else. Recorded: …Be kind.… Now: …Be cruel.…
```

`error.tick` and `error.subject` say where it happened. A recorded answer is never given to another question.

| Option | Default | |
|---|---|---|
| `from` | | The folder of the recorded run |
| `untilTick` | The last complete tick | Where to end |
| `then` | `"stop"` | `"live"` goes on from there with real models and tools |

What a replay needs:

- a journal with `content: "full"`, written by a version that uses the same `formatVersion`. The built-in prompts belong to a version of the engine, so repeat a run with the version that recorded it;
- empty stores. It writes the memories again. A store in a database needs [the scope](../persistence.md) of the new run;
- plugins and tools that repeat themselves. Use [`worldRandom()` and `worldNow()`](../plugins.md#chance-and-time) instead of `Math.random()` and `new Date()`, and declare as `external` a tool that reads something outside. A tool without an `effect` is treated as external: it gives its recorded result and does not run.

What it cannot repeat: changes made by hand from outside while the recorded run was going on, such as pausing an agent or chatting with it in Studio. The replay stops there and says where. Interventions added with `engine.intervene()` during the run are recorded, and do come back.

The dates in the event log of a replay are the start of the tick in which things happened, so two replays of the same run give the same log byte for byte.

## Going on after an interruption

With `then: "live"` the world goes on where the recording ends. After a crash, or to make a finished run longer, start the same program with a new `runId`:

```ts no-check
const engine = new WorldEngine({
  ...sameSettings,
  maxTicks: 40,
  journal: { directory: "./runs" },
  replay: { from: "./runs/first", then: "live" },
});
```

The checkpoint is the journal itself, up to its last complete tick. The ticks before it are repeated without calls, so memories, plans, needs, positions, relationships, rules, queues, budgets and the state of plugins are what they were. The new journal holds the whole run, and the old one is not changed.

- A tick that was interrupted is played again. The calls to external tools that it had already made are not: the agent gets the recorded result. A call that failed, or that has no recorded result, is [uncertain](../plugins.md#tools-that-reach-outside), and is not made again.
- One case is left: a process that dies after a service has received a call, and before the result is written. Only a ledger on disk knows about it. Give [`tools.ledger`](../plugins.md#tools-that-reach-outside) a `FileToolLedger` and an idempotent service if this matters.
- A plugin that does not repeat itself is found before anything new happens, with the tick and the agent, entity or tool that came out different.
- The answers after that point are new. The run ends like an uninterrupted one only if the model answers in the same way, which hosted models do not promise.

Connected worlds have to go on together: see [Federation](../federation.md#going-on-after-an-interruption).

The ticks before the interruption take no calls but some work of the engine, which grows with the length of the run.

## Trying another future

To compare two choices, simulate the common past once and go on from there in different ways. Each branch is a run of its own, with its `runId`, journal and stores:

```ts no-check
async function branch(name: string, change?: WorldIntervention) {
  const engine = buildTheSameWorld({
    runId: name,
    journal: { directory: "./runs" },
    replay: { from: "./runs/base", untilTick: 7, then: "live" },
  });
  if (change) engine.intervene(change);
  await engine.start();
}

await branch("equal-turns", { id: "turns", atTick: 8, rulesPatch: { add: [equalTurns] } });
await branch("by-area", { id: "turns", atTick: 8, rulesPatch: { add: [turnsByArea] } });
```

- Up to tick 7 the branches are identical and call nobody, however many they are. The manifest says where they come from, in `replayOf`.
- An intervention before the end of the common past is a difference from the recording, so it is refused.
- The dice go on as in the recorded run: with the same `seed` two branches differ only by your change and by what the model answers. Give a branch another `seed` for other dice after the origin.
- A journal holds its run from the start, so a branch can have branches, and you can delete a run without touching the others.
- Two branches that differ show what happened in one case each. With a hosted model they would differ also without your change: run several of each before you call it an effect.

## Comparing runs

`compareRuns` reads two or more journals and puts them side by side, tick by tick. It needs neither Studio nor the program that made them. The first run is the reference:

```ts
import { compareRuns } from "worldsim";

const comparison = await compareRuns(
  [
    { from: "./runs/equal-1", group: "equal" },
    { from: "./runs/equal-2", group: "equal" },
    { from: "./runs/area-1", group: "area" },
    { from: "./runs/area-2", group: "area" },
  ],
  {
    metrics: {
      stock: ({ entities }) => (entities["canal"]?.["state"] as { quantity: number } | undefined)?.quantity,
    },
  },
);
for (const { runId, divergence } of comparison.runs) {
  console.log(runId, divergence?.tick, divergence?.cause.type, divergence?.cause.subject);
}
console.log(comparison.metrics["stock"]!.byTick, comparison.groups["area"]?.["stock"], comparison.warnings);
```

- **`divergence`** is the first tick with something different from the first run, and the first difference in it. Agents act in rounds, and what comes from an earlier difference in the same tick is not reported in its place. When agents that think at the same time differ, it is one of their differences. It is where the runs part, which is not always why.
- **`metrics`** has a value for each run and tick. Always there: `actions`, `messages`, `toolCalls`, `blockedActions` and `tokens`, added up since the start, and `averageEnergy`. Yours are functions of [the state at a tick](#reading-a-run-tick-by-tick).
- **`groups`** gives the mean, the sample standard deviation, the minimum and the maximum among the replicas of each group, at the last tick that all the runs have.
- **`warnings`** tells when the runs have different lengths, models, worlds, agents or versions, when one did not reach its end, and when a group has one run only. A single pair of runs shows a difference, not the effect of your change.

Times and dates of the computer are not compared.

## Reading a run tick by tick

`JournalReader.ticks()` gives the state of agents and entities, the relationships, the rules and the events at the end of each tick, without running anything:

```ts
import { JournalReader } from "worldsim";

const journal = await JournalReader.open("./runs/first");
for await (const { tick, agents, events, omitted } of journal.ticks()) {
  console.log(tick, agents["maria"]?.["mood"], events.length, omitted);
}
```

It also works with `content: "none"`. Then it knows which things happened and not their values, and `omitted` names the entries that lack them.

## Why an agent did something

`explainAction` follows an action from what the agent had in front of it to what came out of it:

```ts
import { explainAction } from "worldsim";

const why = await explainAction("./runs/first", "maria:3:1");
console.log(why?.read, why?.missed, why?.outcome, why?.effects);
```

The ID of an action is `<agent>:<tick>:<number>`, as in the event log. The answer comes from the journal, and nothing is computed again: it holds also when agents have moved or rules have changed.

- **`read`** is what entered the prompt. What comes from an action has its `actionId`, so you can go back step by step to the first cause.
- **`respondsTo`** is the stimulus it answers. With `stated: false` the model did not say which, and the engine took the strongest.
- **`missed`** is what happened since the last turn and did not enter the prompt, with the reason: `out_of_range`, `below_floor`, `filtered`, `attention`, `plugin`, or `too_far_or_no_sense` for what was not even considered.
- **`rules`** and **`outcome`** are the rules in force and the verdict. A blocked action has a reason and no effects.
- **`effects`** are the messages it sent, with their recipients, and the tools it used. **`changedInTick`** is what was different at the end of the tick: others who acted in it can be the cause.
- **`cost`** is that of the whole turn.

It shows what was in front of the model, not how the model reasoned. In a journal with `content: "none"` the texts are missing.

[Studio](./studio.md#why-did-they-act) shows the same chain.

## What it is not

The journal does not record assets, or what plugins keep to themselves. The manifest lists these limits. Until 2.0 the format can change between minor versions: 1.9 writes format 1, and this version reads and writes format 2. The reader refuses the ones it does not know.

The cost is in [Scaling](../scaling.md#the-run-journal).
