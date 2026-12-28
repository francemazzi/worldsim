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

- `manifest.json`: version of the engine, settings of the world and of the agents, plugins with their versions, and what the journal does not record. The version of the engine is also the version of the built-in prompts and plugins.
- `journal.jsonl`: one entry per line.

| Entry | What it tells |
|---|---|
| `run:start`, `run:end` | The limits of the run. The end says if it was `completed`, `stopped` or `failed` |
| `tick:start`, `tick:end` | The limits of a tick |
| `rules` | The rules in force, at the start and after a change |
| `model:call` | The request, its settings, the answer or the error, tokens and duration. Also the calls answered by the cache |
| `world:order` | Who acted first, each time that several agents were about to act |
| `tool:definition`, `tool:call` | What models are told about a tool, once, and each call with its input and result |
| `message` | A message for one recipient. A sentence with many hearers is written once, and the others point to it with `sameContentAs` |
| `stimulus` | Something that could be perceived, and whose senses it reached |
| `event` | An entry of the event log: actions, verdicts, interventions, changes of status |
| `agent:state`, `entity:state` | What changed since the last entry of the same agent or entity |
| `relationships` | The relationships that changed or ended |

`seq` counts the entries without gaps, in the order in which things happened. `id` is logical, such as `3/maria/model:call/0`: tick, subject, type, count. It does not depend on which agent was faster. `at` is the clock of the computer and nothing depends on it.

Entries are written while the run goes on, and each tick waits for them. If the file cannot be written the run stops with an error, because a journal with a hole explains nothing. After a crash the last line can be cut: the reader gives all the entries before it and sets `truncated`. An entry that is missing or damaged in the middle is an error.

## Personal data and credentials

A full journal holds everything agents read and wrote. Choose who can read the folder and when to delete it: the engine does not delete journals.

With `journal: { directory, content: "none" }` the files say who did what and when, without texts and values. Every entry lists what it leaves out under `omitted`. This is the default in a world with `privacy`. IDs are always written, so do not use personal data as the ID of an agent.

API keys, headers, MCP environments and arguments, and the credentials in addresses are removed from the manifest. If one of these values appears again in another text, for example in the error of a provider, it is replaced by `[removed]`. A credential shorter than 8 characters, or one that reaches a prompt or a tool in another way, is not recognised.

## What it is not

A journal explains a run. It cannot repeat it yet: replay is [planned for 2.0](../ROADMAP.md). It also does not record what the memory and vector stores hold, embedding requests, assets, and what plugins keep to themselves. The manifest lists these limits. Until 2.0 the format can change between minor versions. `formatVersion` tells which one a file has, and the reader refuses the ones it does not know.

The cost is in [Scaling](../scaling.md#the-run-journal).
