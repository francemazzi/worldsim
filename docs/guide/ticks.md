# Simulation Time (Ticks)

WorldSim is a **discrete-time simulation**: time does not flow continuously, it advances in integer steps called **ticks**. There is no internal notion of "seconds" or "minutes" — a tick is simply a logical unit of simulated time, and _you_ decide what it represents in your scenario (one minute, one hour, one day, one "turn"…).

## The tick loop

Once you call `world.start()`, the engine enters a loop that keeps running until `maxTicks` is reached or `stop()` is called. Every iteration:

1. Increments the world clock (`tick = tick + 1`).
2. Runs one full tick (see pipeline below).
3. Optionally sleeps for `tickIntervalMs` before starting the next one.

Three knobs in `WorldConfig` control the rhythm:

| Option | Meaning | Typical use |
| --- | --- | --- |
| `maxTicks` | How long the simulation runs (default `Infinity`) | `6` for the built-in demos |
| `tickIntervalMs` | Real-time pause between ticks (default `0`) | `2000` in the demo to let a human follow along in the dashboard; `0` in tests/benchmarks to run as fast as possible |
| `tickMinutes` | How much time passes in the world during a tick (default `1`) | `60` when a tick is an hour, `1440` when it is a day |

`tickIntervalMs` is **only** wall-clock pacing — it doesn't change what happens inside the simulation. Setting it to `0` just makes the same 30-tick scenario finish faster.

### How long a tick lasts in the world

`tickMinutes` is the time of the world. These follow it: hourly limits on actions and tokens, needs and sleep, cooldowns, relationship decay, how long a private message waits, and how old a memory is. Their settings describe a tick of one minute, and stay in minutes when a tick is longer. So `decayPerTick: 0.01` is always 0.01 a minute, and with `tickMinutes: 10` a tick adds 0.1.

```ts
const world = new WorldEngine({
  worldId: "farm",
  maxTicks: 48,
  tickMinutes: 60, // a tick is an hour, the run lasts two days
  llm: { baseURL: "https://api.openai.com/v1", apiKey: process.env.OPENAI_API_KEY!, model: "gpt-4o-mini" },
});
world.addAgent({
  id: "ada", role: "person", name: "Ada",
  // In minutes: awake from 6 to 22, every day.
  schedule: { sleepCycle: { activeFrom: 360, activeTo: 1320, period: 1440 } },
  needs: { needs: [{ id: "hunger", value: 0.2, decayPerTick: 0.002 }] },
});
```

- `maxTicks`, `atTick`, `initiativeInterval` and the retention of stimuli count ticks, whatever their length.
- Long ticks move needs in large steps. The default needs are made for minutes: at `tickMinutes: 60` they fill up in two or three ticks, so give your own rates.
- When `tickMinutes` is set, `retentionDays` counts days of the world. Without it, it counts days on the computer's clock, as before.

## What happens inside a single tick

Each tick executes a deterministic pipeline (see `TickOrchestrator.executeTick` in the source):

1. **Clock increment** → `tick`, `context.tickCount`, `messageBus.newTick(tick)`.
2. **`onWorldTick` hook** fires on every registered plugin, then any handler attached via `world.on("tick", …)` runs. The engine then applies the [interventions](/guide/creating-scenarios#interventions-what-happens-to-the-world) of this tick and waits for them.
3. **Per-tick resets** — token budget counters, stale conversations cleanup, neighborhood cache.
4. **Active agent selection** — which `PersonAgent`s will actually "think" this tick:
   - Paused/stopped agents are skipped.
   - Agents with pending messages always run (they have a stimulus to react to).
   - `defaultActiveTickRatio` and per-agent schedules (via `ActivityScheduler`) downsample the rest, so you don't pay an LLM call for every agent on every tick.
5. **Parallel agent reasoning** — selected agents think at the same time, up to `maxConcurrentAgents`, and act one at a time ([below](#who-hears-what-and-who-comes-first)). Each agent can internally loop up to `iterationsPerTick` times (recall memory → build context → call LLM → execute tools → act).
6. **Plugin action hooks** — each collected `AgentAction` goes through `onAgentAction`, which can rewrite or annotate it, then to `afterCommit`, where plugins react. In `enforce` mode both have already run during the turn of the agent.
7. **Relationship decay** is batched across all agents, active or not, and depends only on the ticks that have passed.
8. **ControlAgent evaluation** — governance agents rule each action as `allowed`, `warned` or `blocked`. Without a usable answer it is `undecided`; if nobody was asked it is `not_evaluated`. In [`enforce` mode](/guide/creating-scenarios#governance-watch-or-decide), the default in a world with a governance agent, actions are judged in step 5, before they take effect. In `observe` mode this step records what has already happened.
9. **Action batch hooks + ControlAgent tick** — plugins see the final batch, governance agents run their own reasoning.
10. **Control events applied** — the `pause`, `resume` and `stop` requests of control agents and token budgets take effect, and the engine waits for the `onAgentStatusChange` hooks. **A request made at tick N is in force from tick N+1.** `world.pauseAgent()`, `resumeAgent()` and `stopAgent()` act immediately.

### Who hears what, and who comes first

How fast a model answers cannot change what happens. With the same answers, a run ends in the same state with one agent at a time or with a hundred.

- **What agents do during a tick is noticed from the next one**: speech, physical acts, SMS and calls, in every `interaction.mode`. What the world does before the agents (hooks, tick handlers, interventions, entities) is noticed in the same tick.
- **A reply takes a tick**, whatever `iterationsPerTick` is. There is no way yet to exchange several turns inside one tick.
- **Each message is read once.** It waits for an agent that is paused or does not take part in the tick, and up to 100 wait (`messageRouting.maxUnread`). `speechTtlTicks` and `privateMessageTtlTicks` make them expire. Speech in perception mode lasts as long as its stimulus: nobody hears later what was said while it was away.
- **Changes wait for everybody.** An agent that is about to act, or to use a tool that writes, waits until every other agent does the same or has finished. Then they act one at a time, and go on.
- **The order is drawn**, again each time, from the `seed` of the world. An agent with a higher `priority` comes first. When two want the last loaf the first one gets it, and the other is told that there is none left.

```ts
import { WorldEngine } from "worldsim";

const world = new WorldEngine({
  seed: "run 2", // another seed, another order
  llm: { baseURL: "https://api.openai.com/v1", apiKey: process.env.OPENAI_API_KEY!, model: "gpt-4o-mini" },
});
world.addAgent({ id: "mayor", role: "person", name: "Mayor", priority: 1 });
```

Tools with `effect: "read"` and `"external"` do not wait, so a slow service keeps nobody else waiting. What an external tool answers can depend on when it is asked. See [the cost of waiting](/scaling#the-cost-of-waiting).

Everything temporal in the world is expressed in ticks: memory consolidation windows, relationship strength decay, conversation idle timeout, per-tick token budgets, scheduled control events, and so on.

See [Architecture](/architecture) for a deeper dive into `TickOrchestrator` and agent internals.

## Concrete example — Sun Village

The [`community-demo`](https://github.com/francemazzi/worldsim/tree/main/examples/community-demo) scenario, which `npx worldsim demo village` runs, has 9 villagers and 1 governance agent. It lasts **6 ticks**, with a pause of **2 seconds** after each:

```json
{
  "maxTicks": 6,
  "tickIntervalMs": 2000,
  "interventions": [
    { "id": "rationing", "atTick": 4, "publicEvent": { "text": "The mayor announces water rationing…" } }
  ]
}
```

With `iterationsPerTick: 2` a single tick can contain up to two internal LLM reasoning steps per agent, enough to read incoming messages, check a tool (`check_weather`, `observe_environment`), decide how to react, and reply. The others hear the reply in the next tick.

- **Ticks 1–3** are life in the village before the announcement.
- **Tick 4**: the intervention is applied before the agents decide. Every villager reads the announcement in that tick, and the new rules are in force from then on.
- **Ticks 4–6** are the reaction. At the end the command prints mood, energy, messages and tool use before and after tick 4.

The weather is a recording of a dry week in Florence in July 2022, so every run starts from the same conditions. Add `--live-data` for the current weather. The evaluation scenario [`water-rationing`](https://github.com/francemazzi/worldsim/tree/main/evaluation/scenarios/water-rationing) has the same announcement in a run of 30 ticks.

## Concrete example — lifecycle control

The `basic-world` example shows ticks as **injection points** for host-driven events:

```typescript
world.on("tick", (tick) => {
  if (tick === 5)  world.pauseAgent("person-2", "Fase di test");
  if (tick === 8)  world.resumeAgent("person-2");
  if (tick === 15) world.stopAgent("person-4", "Missione completata");
});
```

Because the tick loop is the single clock of the simulation, scheduling "at tick N do X" is trivial — no cron, no timers, no race conditions. You can inject policy changes, simulated crises (a price shock, a rumor, a blackout) or agent lifecycle events deterministically at specific ticks. The host-driven timeline stays stable; the exact LLM text can still vary by model, provider and temperature.

## Pause, resume, stop

- `pause()` lets the current tick finish and resolves when nothing is running. The clock freezes there, and `start()` resolves too.
- `resume()` continues from the same tick, and no state is lost. A world never runs two ticks at once, even if you resume it before the pause has taken effect.
- `stop()` lets the current tick finish, then ends the world.
- The end is the same after the last tick, after `stop()` and after an error: MCP and federation connections close and `onWorldStop` runs with the full event log, once for each world. After an error the log also has `world:failed`, and `start()` or `resume()` rejects.
- A world runs once. To run the scenario again, create a new `WorldEngine`.

A plugin or a tick handler can call the same methods. They take effect when the tick is over, so awaiting them there returns at once.

## Choosing `maxTicks` and `tickIntervalMs`

| Use case | `maxTicks` | `tickIntervalMs` | Notes |
| --- | --- | --- | --- |
| Live demo in the Studio dashboard | 20–50 | 1000–2000 | Human-watchable pace |
| Automated evaluation / CI | 20–100 | `0` | Run at full speed |
| Benchmarks | 100+ | `0` | Measure throughput |
| Long-horizon emergent dynamics | 200+ | `0` or small | Combine with `defaultActiveTickRatio` < 1 to keep LLM costs bounded |

If you're unsure, start with the community demo's numbers (`maxTicks: 30`, `tickIntervalMs: 2000`) and tune from there.
