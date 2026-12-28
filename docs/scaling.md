# Scaling to Production

This document covers the knobs and strategies available in `worldsim` to scale simulations from a handful of agents to thousands, while keeping LLM costs and latency under control.

---

## What has been measured

`npm run bench:report` runs whole worlds on a mock model that answers in 5 ms, with outbound network blocked. It measures the overhead of the engine, not the time or the cost of a real model.

| Scenario | Agents | Active per tick | Average tick | Model calls | Max concurrent |
|---|---|---|---|---|---|
| All active, no cap | 100 | 100 | 87 ms | 300 | 100 |
| All active, cap 20 | 100 | 100 | 79 ms | 300 | 20 |
| Cap 20, neighborhoods | 100 | 100 | 75 ms | 300 | 20 |
| Cap 50, neighborhoods, schedules | 500 | about 152 | 206 ms | 456 | 50 |
| Cap 50, neighborhoods, schedules | 1000 | about 303 | 986 ms | 909 | 50 |

One run of 3 ticks per row on 2026-12-26, Apple M4 Max, Node 22, in-memory stores. Benchmarks published before 1.7 did not reach the mock model and should be ignored. There are no published results with real models at this scale yet ([roadmap](./ROADMAP.md), RM-013 and RM-038).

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

By default, up to 100 active agents execute in parallel each tick. Use `maxConcurrentAgents` to change how many run simultaneously via the `BatchExecutor` semaphore pattern. It takes a whole number from 1, or `Infinity`.

```ts
const engine = new WorldEngine({
  llm,
  maxConcurrentAgents: 20, // At most 20 agents thinking at once
});
```

`BatchExecutor` (in [`../src/engine/BatchExecutor.ts`](../src/engine/BatchExecutor.ts)) uses `executeSettled()` so that a single agent failure never crashes the tick. Failed agents are logged and skipped.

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
      period: 24,               // Cycle length in ticks
    },
    cooldownTicks: 3,           // Minimum ticks between activations
    actionsPerHour: 10,         // Max actions per simulated hour
  },
  // ...
});
```

The scheduler uses deterministic hashing so the same agent on the same tick always gets the same activation decision, making simulations reproducible.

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

At scale, having a `ControlAgent` evaluate every action is expensive. Use `controlSamplingRate` to reduce governance LLM calls:

```ts
const engine = new WorldEngine({
  llm,
  controlSamplingRate: 0.2, // Evaluate 20% of actions; the rest are logged as not_evaluated
});
```

Set to `0.1`-`0.3` at scale to reduce ControlAgent LLM calls by 70-90%. Only non-safe actions are subject to sampling; the exact selection is randomized per tick.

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
