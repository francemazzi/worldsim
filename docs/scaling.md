# Scaling

How to run larger worlds while keeping model cost and latency under control, and how far this has been measured.

**What the evidence covers:**

- **With a real model:** the benchmark has 6 agents for 3 ticks, one run per row. The largest published runs are those of the [rumour study](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#study-28-december-2026), with 12 agents for 10 ticks, which did not measure speed. Both used small local models.
- **With a mock model:** 1,000 agents for 20 ticks, and 5,000 for 10 ticks. This measures the engine, not the answers, the time or the cost of a real model.
- **Above 5,000 agents:** not measured.

**Known limits:**

- A tick waits for all its agents, so slow model calls make slow ticks. With a real model, the calls take most of the time.
- A world runs in one Node.js process. [Federation](./federation.md) connects separate worlds: it does not split one world over several machines.
- The settings below reduce or limit model calls. Their effect on a large world with a real model has not been measured.

---

## What has been measured

There are three profiles, because a faster router, a faster engine and a faster model are three different things. Each row changes one thing from the base. All were run on 2026-12-28 on an Apple M4 Max with Node 22 and in-memory stores.

### Router only

Finding who hears an utterance and delivering it. No engine and no model. `npm run bench:router -- --repeats=3`

| | Utterances | Hearing checks | Deliveries | p50 each | p95 each |
|---|---|---|---|---|---|
| base: 1,000 agents in 500 m × 500 m | 2,500 | 191,493 | 72,117 | 0.03–0.04 ms | 0.04–0.06 ms |
| dense: side ÷ 5 | 2,500 | 2,456,998 | 1,194,678 | 0.27–0.28 ms | 0.67–0.70 ms |
| sparse: side × 10 | 2,500 | 2,298 | 939 | 0.01–0.02 ms | 0.02 ms |
| few active: a fifth of the active agents | 500 | 38,089 | 14,475 | 0.03 ms | 0.04 ms |
| everyone speaks: every turn is speech | 5,000 | 383,573 | 145,284 | 0.03 ms | 0.04 ms |

Range over 3 runs. Agents hear at 50 m. The counts are the same at every run and on every machine, and a test fails if the hearing checks grow.

### Engine on a mock model

Whole worlds in perception mode, on a model that answers in 5 ms, with outbound network blocked. It measures the engine, not the time or the cost of a real model. `npm run bench:mock -- --repeats=3`

| | Model calls | Input tokens per call | p50 tick | p95 tick |
|---|---|---|---|---|
| base: 200 agents, half active, 500 m × 500 m | 2,055 | 1,322 | 19–20 ms | 22 ms |
| dense: side ÷ 5 | 2,055 | 1,617 | 28–30 ms | 31–33 ms |
| sparse: side × 10 | 2,055 | 971 | 19–20 ms | 20–21 ms |
| few active: a fifth of the active agents | 448 | 1,054 | 8–9 ms | 9–10 ms |
| everyone speaks: every turn is speech | 2,055 | 1,360 | 22–24 ms | 23–25 ms |
| long history: 50 past conversations each | 2,055 | 1,667 | 24–25 ms | 26 ms |
| 15 tools: 15 tools each | 2,055 | 2,260 | 75–80 ms | 92–107 ms |
| 1,000 agents | 9,862 | 1,575 | 213–222 ms | 244–265 ms |

Range over 3 runs of 20 ticks, at most 50 agents at a time. Half of the turns are speech, except where the row says otherwise. Tokens are estimated at one for every 4 characters. All the agents think at every turn they have: [quiet turns](./perception.md#quiet-turns) are switched off.

### Hybrid populations on a mock model

How the engine handles [a crowd on rules](#rules-for-the-crowd): 1% of the agents on the full model, 9% on the light one and 90% on rules, of whom one in a hundred per tick asks for a promotion of 2 ticks. Both models are the same mock, which answers in 5 ms, so this says nothing about the time of real ones. `npx tsx --expose-gc benchmarks/hybrid.ts 5000`, and the same with `all-model`.

| | Full model calls per tick | Light model calls per tick | p50 tick | p95 tick | Highest heap |
|---|---|---|---|---|---|
| 500, hybrid | 9 | 45 | 73–75 ms | 83–88 ms | 151–152 MB |
| 1,000, hybrid | 19 | 90 | 138–148 ms | 181–188 ms | 210–242 MB |
| 5,000, hybrid | 97 | 450 | 1.1–1.6 s | 1.4–2.3 s | 570–586 MB |
| 500, all on the full model | 500 | 0 | 137–170 ms | 158–208 ms | 178–184 MB |
| 1,000, all on the full model | 1,000 | 0 | 290–337 ms | 446–529 ms | 225–230 MB |
| 5,000, all on the full model | 5,000 | 0 | 2.9–3.1 s | 4.8–6.7 s | 650–851 MB |

Range over 3 runs of 10 ticks on 2026-12-28, at most 50 agents at a time, 2,000 agents for each km², in-memory stores and no journal. The machine was also doing other work. The rules of this benchmark are three lines long, and memory grows with the length of the run.

### The run journal

What [recording a run](./guide/run-journal.md) adds to the worlds of the mock profile. `npx tsx benchmarks/journal.ts`

| | No journal | `content: "none"` | `content: "full"` | Size per agent and tick, none and full |
|---|---|---|---|---|
| 200 agents | 25–28 ms | 28–33 ms | 32–34 ms | 1.1 KB, 4.6 KB |
| 200 agents, 50 past conversations each | 29–43 ms | 35–44 ms | 35–65 ms | 1.1 KB, 5.3 KB |
| 1,000 agents | 213–258 ms | 249–270 ms | 269–285 ms | 2.8 KB, 7.2 KB |

Median tick, range over 3 runs, on 2026-12-28 with Node 22. The machine was also doing other work, so compare the columns with each other and not with the table above. A real model gives longer answers than the mock.

### The whole system on a real model

`llama3.1:8b` (Q4_K_M) on a local Ollama on the same machine, chosen with `LLM_BASE_URL` and `LLM_MODEL`: `npm run bench:real -- --max-cost=1 --input-price=0 --output-price=0`

| | Model calls | Tokens in / out | p50 call | p95 call | Accepted decisions |
|---|---|---|---|---|---|
| base: 6 agents, 3 ticks, 50 m × 50 m | 18 | 21,475 / 1,713 | 8.4 s | 17.4 s | 16 |
| few active: each agent has a turn in a fifth of the ticks | 3 | 3,564 / 281 | 2.8 s | 2.9 s | 3 |
| long history: 50 past conversations each | 18 | 29,845 / 1,886 | 11.3 s | 22.4 s | 18 |
| 15 tools: 15 tools each | 33 | 85,129 / 1,761 | 17.9 s | 32.4 s | 27 |

One run per row, not repeated, so small differences mean nothing. No request was retried. A local model has no price, so the cost per accepted decision was not measured. These are small worlds: there are no published results with real models at 50 agents or more yet ([roadmap](./ROADMAP.md), RM-038).

The real profile starts only with a spending limit and the prices of the model, in USD for a million tokens. Before each call it counts the most that call can cost, retries included, and stops before going over. With a paid model it also reports the cost per accepted decision.

Each command writes a JSON file to `benchmarks/results` with the profile, version, configuration, hardware and every run. Benchmarks published before 1.7 did not reach the mock model and should be ignored.

### The report of a long run

`npx tsx benchmarks/report.ts` sends a made-up run of 1,000 agents and 1,000 ticks, one million actions, through the report plugin alone. No engine loop and no model.

| Report | Collecting | Building | Peak heap |
|---|---|---|---|
| Actions in memory | 2.4 s | 1.5 s | 657 MB |
| With `--action-log` | 3.6 s | 0.9 s | 307 MB |
| Before [issue 53](https://github.com/francemazzi/worldsim/issues/53) | 1.3 s | 11.3 s | 829 MB |

One run per row on 2026-12-28, Apple M4 Max, Node 22, while the machine was doing other work. Heap sampled at each tick.

---

## Concurrency control

By default, up to 100 active agents execute in parallel each tick. Use `maxConcurrentAgents` to change how many run simultaneously. It takes a whole number from 1, or `Infinity`.

```ts
const engine = new WorldEngine({
  llm,
  maxConcurrentAgents: 20, // At most 20 agents thinking at once
});
```

A single agent failure never crashes the tick. Failed agents are logged and skipped.

### The cost of waiting

Agents [act one at a time, when all have finished thinking](/guide/ticks#who-hears-what-and-who-comes-first). An agent that waits leaves its place to another one, but each round of tools that write lasts as long as its slowest answer:

| Agents | At the same time | Model | Tools that write, for each turn | 1.9 | 2.0 |
|---|---|---|---|---|---|
| 200 | 100 | mock, at once | 0 | 72 ms | 73 ms |
| 200 | 100 | mock, at once | 2 | 201 ms | 210 ms |
| 50 | 100 | mock, 50 to 400 ms | 0 | 391 ms | 392 ms |
| 50 | 100 | mock, 50 to 400 ms | 2 | 880 ms | 1164 ms |
| 50 | 10 | mock, 50 to 400 ms | 2 | 2409 ms | 2558 ms |

Time for each tick, median of 3 runs of 6 ticks with a mocked model, on 2026-12-28 (Apple M4 Max, Node 22), with [`benchmarks/twoPhase.ts`](https://github.com/francemazzi/worldsim/blob/main/benchmarks/twoPhase.ts). The two versions ran at the same time. Tools without a declared `effect` wait too: declare `"read"` or `"external"` when it is true.

### Provider limits

`maxConcurrentAgents` does not count control agents, summaries and embeddings. To respect the limits of a provider, share one `ProviderQueue` among everything that calls it:

```ts
import { OpenAIEmbeddingAdapter, ProviderQueue, WorldEngine } from "worldsim";

const queue = new ProviderQueue({
  maxConcurrentRequests: 8,
  maxTokensPerMinute: 200_000,
});

const engine = new WorldEngine({
  llm: { ...llm, queue },
  embeddingAdapter: new OpenAIEmbeddingAdapter({ queue }),
});
```

- Requests start in order of arrival, and each retry takes a new place. The number of attempts stays the one of `maxRetries`.
- A request counts in `maxTokensPerMinute` with an estimate, about one token for every 4 characters plus `maxTokens`, until the provider reports its usage. Leave a margin.
- Agents with an `llm.baseURL` of their own do not use the queue of the world. Give each provider its own queue, and share a queue between worlds that use the same account.

---

## Activity scheduling

Not every agent needs to run every tick. The `ActivityScheduler` (in [`../src/scheduling/ActivityScheduler.ts`](../src/scheduling/ActivityScheduler.ts)) supports several gating mechanisms:

### World-level active ratio

Set `defaultActiveTickRatio` to randomly skip agents each tick. A value of `0.1` means roughly 10% of agents are active per tick. Agents with pending messages always bypass this gate.

```ts
const engine = new WorldEngine({
  llm,
  defaultActiveTickRatio: 0.1, // 10% of agents active per tick
});
```

### Per-agent schedules

Each agent can have a fine-grained `schedule` in its config:

```ts
engine.addAgent({
  id: "shopkeeper",
  role: "person",
  name: "Shopkeeper",
  schedule: {
    activeTickRatio: 0.5,       // Active 50% of ticks
    sleepCycle: {
      activeFrom: 6,            // Start of active period within cycle
      activeTo: 22,             // End of active period
      period: 24,               // Cycle length, in ticks of one minute
    },
    cooldownTicks: 3,           // Minimum ticks between activations
    actionsPerHour: 10,         // Max actions per simulated hour
  },
  // ...
});
```

The scheduler uses deterministic hashing so the same agent on the same tick always gets the same decision from `activeTickRatio`. A new run can still differ, because the answers of the model can. To repeat a run, [record it](./guide/run-journal.md#repeating-a-run).

---

## Token budget tracking

`TokenBudgetTracker` (in [`../src/scheduling/TokenBudgetTracker.ts`](../src/scheduling/TokenBudgetTracker.ts)) monitors LLM token consumption per agent at three granularities: per-tick, per-hour, and lifetime. When a budget is exceeded, a configurable policy fires.

```ts
engine.addAgent({
  id: "expensive-agent",
  role: "person",
  name: "Expensive agent",
  tokenBudget: {
    perTick: 4_000,        // Max tokens per tick
    perHour: 50_000,       // Max tokens per simulated hour
    lifetime: 1_000_000,   // Max tokens over agent lifetime
    policy: "pause",       // "pause" | "degrade" | "stop"
  },
  // ...
});
```

No request is sent beyond a limit. Before each one, also inside a tool loop, the engine sets aside an estimate of its tokens and corrects it with the usage the provider reports. If less than a full answer fits, it asks for a shorter one. If nothing fits, the turn ends, the log has `budget:exhausted` and private messages stay unread.

At the tick limit the agent just ends its turn. At the hour and lifetime limits the policy decides:
- **`pause`** — pauses the agent. It resumes by itself when the hour renews, unless someone else has paused it. After the lifetime limit it stays paused.
- **`stop`** — permanently stops the agent.
- **`degrade`** — from `degradeAt` on (80% of a limit by default) the agent acts with fewer memories and no semantic recall. At the limit it makes no request until the limit renews.

**How exact it is.** The estimate counts one token for every 4 characters of the prompt, and `llm.maxTokens` for the answer. One request can exceed the limit when the prompt has more tokens than that, as happens with some languages and with code, or when `maxTokens` is not set and the answer is longer than 4,096 tokens. Set `maxTokens`, and keep a margin. If the provider reports no usage, the estimate counts against the budget.

`TrackingLLMAdapter`, which wraps the adapter of each agent, does all this.

---

## Neighborhood optimization

`NeighborhoodManager` (in [`../src/graph/NeighborhoodManager.ts`](../src/graph/NeighborhoodManager.ts)) limits how many relationships each agent maintains, reducing the social graph size and LLM context bloat.

```ts
engine.addAgent({
  id: "villager",
  role: "person",
  name: "Villager",
  neighborhood: {
    maxContacts: 20,     // Hard cap on active relationships
    groups: ["village"],  // Group-scoped queries
  },
  // ...
});
```

Key features:
- **Relationship decay** — strength decreases by `decayRate` (default 0.01) per tick of no interaction.
- **Pruning** — relationships below `minStrength` (default 0.05) are removed.
- **Batch processing** — decay and pruning run in a single pass each tick, for inactive agents too, and handle each relationship once.
- **Per-tick cache** — neighbor lookups are cached and reset each tick to avoid redundant graph queries.

---

## Response caching

Enable LLM response caching to avoid redundant calls when agents receive similar prompts:

```ts
const engine = new WorldEngine({
  llm,
  enableResponseCache: true,
  responseCacheTtl: 5, // Responses expire after 5 ticks
});
```

The `ResponseCache` (in [`../src/llm/ResponseCache.ts`](../src/llm/ResponseCache.ts)) is an LRU cache keyed by message content hash. It only caches `chat()` calls, never `chatWithTools()` calls (which have side effects). The cache holds up to 500 entries and lazily evicts expired entries when the tick advances.

Each world has a cache of its own, so replicas of an experiment do not share answers. Inside one world the cache makes agents with the same prompt answer alike: leave it off, as it is by default, when their answers should be independent.

---

## Token usage and cost

`engine.getTokenUsage(agentId)` and the report count what was used at the provider. A request answered by the response cache counts as a request (`lifetimeRequests`, `cacheHits`) and uses no tokens. Budgets use the same numbers.

```ts
const engine = new WorldEngine({
  llm: { baseURL: "...", apiKey: "...", model: "large-model" },
  observability: {
    pricing: {
      currency: "EUR",
      models: {
        "large-model": { inputPer1k: 0.01, outputPer1k: 0.03 },
        "small-model": { inputPer1k: 0.001, outputPer1k: 0.002 },
      },
    },
  },
});
```

- `inputPer1k` and `outputPer1k` directly under `pricing` apply to the models without a price of their own.
- The totals of the report (`metrics.totalTokens`, `metrics.llmUsage`, `metrics.estimatedCost`) include the calls that belong to no agent, such as reading PDF rules and summarising memories. `getTokenUsage(WORLD_USAGE_ID)` returns them. Embeddings are not counted.
- When a provider does not report the tokens of a request, the request is in `unknownUsageRequests` and `estimatedCost.incomplete` is `true`: the real cost is higher. The same happens for a model without a price.

---

## Light LLM tier

Route less critical agents to a cheaper/faster model:

```ts
const engine = new WorldEngine({
  llm: { baseURL: "...", apiKey: "...", model: "gpt-4o" },
  lightLlm: { baseURL: "...", apiKey: "...", model: "gpt-4o-mini" },
});

engine.addAgent({
  id: "background-npc",
  role: "person",
  name: "Background npc",
  llmTier: "light", // Uses lightLlm config instead of main llm
  // ...
});
```

Agents without `llmTier` (or with `llmTier: "default"`) use the main `llm` config. If `lightLlm` is not set, light-tier agents fall back to the main model.

Source: [`../src/llm/LLMAdapterPool.ts`](../src/llm/LLMAdapterPool.ts)

---

## Rules for the crowd

In a large world most people do ordinary things. With a `policy`, a function decides in place of the model:

```ts
import { WorldEngine, worldRandom, type AgentPolicy } from "worldsim";

const farmer: AgentPolicy = ({ percepts, state }) => {
  if (state.energy < 20) return { actionType: "finish", stateUpdate: { energy: 80 } };
  const question = percepts.find(({ stimulus }) => String(stimulus.payload).includes("?"));
  if (question && worldRandom() < 0.5) return { actionType: "speak", content: "Ask me after the harvest" };
  return { actionType: "interact", content: "works in the field" };
};

const village = new WorldEngine({ llm, promotions: { maxAtOnce: 10, maxTotal: 200 } });

village.addAgent({
  id: "farmer-1",
  role: "person",
  name: "Farmer 1",
  policy: farmer,
  promotion: {
    when: ({ percepts }) => (percepts.some(({ stimulus }) => String(stimulus.payload).includes("flood")) ? "heard of a flood" : undefined),
    ticks: 3,
  },
});
```

The function gets the facts a model would find in its prompt: unread messages, percepts, state, relationships, needs, the results of the tools it used and its rejected actions. Its memories are not there. It returns an action, tools to use with `toolCalls`, or `undefined` when there is nothing to do.

- It is a person like the others. It hears only what reaches it, its actions go through the same governance, and its speech reaches the same people. It makes no model calls during a tick.
- It must depend only on what it is given. For a draw use `worldRandom()`, not `Math.random()`, or the run cannot be [repeated](./guide/run-journal.md#repeating-a-run).
- It decides at every tick. Set `initiativeInterval` on the agent to let quiet ticks pass.

### A stronger model for a while

`promotion` gives the agent the main model, or the one in `promotion.llm`, when `when` returns a reason. It also works for an agent with `llmTier: "light"`. After `ticks` ticks the agent is back to what it was, with what it learned: it is the same agent, and its memories, beliefs and relationships stay.

Promotions cost money, so they have limits: `maxTimes` for each agent, by default 1, and `promotions.maxAtOnce` and `maxTotal` for the world. A world where someone can be promoted does not start without `maxAtOnce`. The event log has `agent:promoted` with the reason, `agent:promotion-ended`, and `agent:promotion-refused` when there was no room.

### What a hybrid run can tell

Rules are assumptions, and in a hybrid world they decide most of what happens. **Do not expect the same results as with a model for everybody.** Say in what you publish which part of the population follows rules, and compare a small version of your world in both ways first.

A small check shows why. Eight neighbours for 5 ticks on a local `llama3.1:8b`, then the same with six of them on three lines of rules, with three seeds, on 2026-12-28 (`npx tsx benchmarks/hybridDifference.ts`):

| | Model calls | Share of actions that are speech | Mean familiarity |
|---|---|---|---|
| All on the model | 40 | 0% | 0 |
| 2 on the model, 6 on rules | 10 | 28–42% | 0.14–0.26 |

This model only watched, the rules made people talk, and the relationships of the village follow from that. The two people who kept the model never spoke in either case. Another model or other rules give another difference.

Why it works like this: [ADR 020](./adr/020-hybrid-populations.md).

Source: [`../src/types/PolicyTypes.ts`](../src/types/PolicyTypes.ts)

---

## Custom model adapters

`adapterFactory` builds the adapter for each distinct LLM configuration. Use it to plug in another provider, or to count, record or fake model calls. Persons, control agents and world-level calls all go through it.

```ts
const engine = new WorldEngine({
  llm,
  adapterFactory: (config) => new OpenAICompatAdapter(config), // the default
});
```

Agents with the same `baseURL`, `apiKey` and `model` share one adapter.

---

## Control sampling

Having a `ControlAgent` evaluate every action costs tokens. In `observe` mode, `controlSamplingRate` evaluates only a part of them:

```ts
const engine = new WorldEngine({
  llm,
  governance: { mode: "observe" },
  controlSamplingRate: 0.2, // Evaluate 20% of actions; the rest are logged as not_evaluated
});
```

- Only actions that can affect others are sampled. The choice depends on the action IDs, so it changes from tick to tick.
- Each control agent reads up to 20 actions per request. Sampling shortens what it reads, but saves requests only when a tick has more than 20 actions to evaluate.
- Violations among the actions left out are not seen. In `enforce` mode, the default in a world with a control agent, sampling does not apply.

---

## Proximity-based messaging

In large worlds, broadcasting messages to all agents is wasteful. Use `defaultBroadcastRadius` to scope messages by spatial proximity:

```ts
const engine = new WorldEngine({
  llm,
  defaultBroadcastRadius: 1.0, // 1km radius
});
```

Agents with a `location` in their profile will only receive messages from nearby agents. Agents without a location or with radius `0` fall back to global broadcast (backward-compatible).

---

## Queue/workers for async operations

For heavy async work (embedding generation, persistence writes, memory consolidation), consider:

- Running `engine.consolidate()` on a cron schedule rather than every tick.
- Using `BrainMemory.saveBatch()` instead of individual saves (the engine does this by default).
- Placing embedding calls behind a worker queue if your `EmbeddingAdapter` has rate limits.

Memory consolidation is opt-in and triggered explicitly:

```ts
// Run after the simulation or on a timer
const results = await engine.consolidate();
// Returns ConsolidationResult[] with stats per agent
```

---

## Observability

### Event log

The engine maintains a circular buffer event log (default 10,000 entries, configurable via `eventLogMaxSize`). Access it with:

```ts
const events = engine.getEventLog();
```

Events include: `agent:error`, `plugin:error` (a hook threw), `agent:paused`, `agent:resumed`, `agent:stopped`, `action:blocked`, `action:warned`, `action:undecided` (a control agent gave no usable verdict), `action:executed`, `intervention:applied`, `intervention:failed`, `action:invalid` (the model response was not a valid action, with the reason), `action:repaired` (valid after asking again, see `responseRepairAttempts`), `memory:write-failed` (an action was not saved in the memory or persistence store), `memory:projection-failed` (it was saved, but semantic search cannot find it), `budget:exhausted` (a request did not fit in the token budget, so it was not sent), `message:expired` (a private message nobody read, see `messageRouting.privateMessageTtlTicks`) and `world:failed` (an error ended the run).

### Plugin hooks for metrics

Use plugin hooks to export metrics to your observability stack:

```ts
engine.use({
  name: "metrics",
  version: "1.0.0",
  parallel: true,
  async onWorldTick(tick, ctx) {
    metrics.gauge("worldsim.tick", tick);
  },
  async onAgentActionsBatch(actions, ctx) {
    metrics.increment("worldsim.actions", actions.length);
  },
});
```

### ReportGeneratorPlugin

The built-in `ReportGeneratorPlugin` collects comprehensive simulation data (action distributions, mood/energy trajectories, timeline, relationship evolution) and produces a `SimulationReport` when the world stops.

Source: [`../src/plugins/built-in/ReportGeneratorPlugin.ts`](../src/plugins/built-in/ReportGeneratorPlugin.ts)

---

## Guardrails

### Timeouts

- `maxTicks` — hard cap on simulation length. The tick loop exits when reached.
- `tickIntervalMs` — minimum delay between ticks (useful for real-time simulations).
- `ConversationManager` stale threshold — auto-ends conversations that idle for too many ticks.

### Kill switches

- `engine.stop()` — gracefully stops the engine after the current tick.
- `engine.stopAgent(id, reason)` — immediately stops a specific agent.
- Token budget `"stop"` policy — auto-kills agents that exceed their lifetime token budget.
- `ControlAgent` — can autonomously stop agents via its `control_agent` tool.

### Event log size

The event log uses a `CircularBuffer` (default 10,000 entries). Oldest events are discarded when full, preventing unbounded memory growth.

```ts
const engine = new WorldEngine({
  llm,
  eventLogMaxSize: 50_000, // Increase if you need more history
});
```
