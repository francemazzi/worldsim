# Quick Start

WorldSim needs Node.js 22 or later.

## See it without a model

```bash
npx worldsim demo --offline
```

No API key, no network and no cost. Four colleagues prepare a launch planned for Friday, and the director announces in the meeting room that it moves up to Wednesday. The output says who heard it, who was told by a colleague and whose plan changed. The replies are scripted, but the engine decides who hears what, as in any other world. The last line is the command that runs the same office with a real model.

`npx worldsim demo village --offline` does the same with a different group: four villagers who share a well.

## Run the demo

```bash
npm install worldsim
OPENAI_API_KEY=sk-... npx worldsim demo
# Open http://localhost:4400 and follow each person in the office
```

Or with Docker:

```bash
export WORLDSIM_STUDIO_TOKEN="$(openssl rand -hex 32)"
OPENAI_API_KEY=sk-... docker compose up
# Open http://localhost:4400 and enter the token: echo "$WORLDSIM_STUDIO_TOKEN"
```

## Two futures in a few lines

```typescript
import { createWorld } from "worldsim";

const world = await createWorld({ scenario: "agricultural-community", population: 10, seed: 42 });
await world.run(3);

const alternative = world.fork();
alternative.inject({ type: "price-shock", resource: "fertilizer", multiplier: 1.8 });
await Promise.all([world.run(3), alternative.run(3)]);

const comparison = await world.compare(alternative);
console.log("They part at tick", comparison.runs[1]?.divergence?.tick);
console.log("Actions", comparison.metrics["actions"]?.last, "tokens", comparison.metrics["tokens"]?.last);
await Promise.all([world.close(), alternative.close()]);
```

It needs a provider in the environment, such as `OPENAI_API_KEY`, and makes about 90 calls or more. The people, their money and the prices are made up. Two runs with a real model can differ also without a shock, so one pair is an example and not a measurement: for that see [Experiments](#experiments).

- `run(3)` runs three **more** ticks. `run(50)` twice is the same as `run(100)`.
- `seed` draws the people and the choices of the engine, such as who acts first. It does not decide what a model answers.
- `fork()` gives another world with the same past. The past is repeated from the journal, without calls to models.
- `inject()` applies a change at the start of the next tick: `announcement`, `message`, `price-shock` or `entity`.
- `compare()` gives the tick where each world first differs, and the numbers of each. See [Comparing runs](./run-journal.md#comparing-runs).
- `scenario` can also be [a scenario of your own](./creating-scenarios.md), and `adapterFactory` another provider or a fake model.
- The journals go to a temporary folder that is removed when the process ends. Set `journal` to keep them. They hold everything agents read and write.

`world.engine` is the `WorldEngine` underneath, for all that is not here. Use `setup` to add plugins, tools and agents before the start, so that forks have them too.

### Experiments

`createExperiment` runs several branches from one plan, each with replicas:

```typescript
import { compileScenarioFile, createExperiment } from "worldsim";

const experiment = createExperiment({ plan: compileScenarioFile("village.json"), journal: "runs", seed: 42 });
const { runs, comparison } = await experiment.run({
  forkAt: 10,
  replicas: 5,
  branches: {
    control: [],
    notice: [{ type: "announcement", text: "The well closes tomorrow." }],
  },
});
console.log(comparison?.groups);
```

The ticks up to `forkAt` are lived once, so their calls are paid once. All replicas then share that past: they show how much the future varies, not how much the past could have. With `forkAt: 0` each one starts from the beginning. A run that fails keeps its `error` in `runs` and stays out of the comparison.

## Minimal TypeScript world

```typescript
import {
  WorldEngine,
  ConsoleLoggerPlugin,
  InMemoryMemoryStore,
  InMemoryGraphStore,
  resolveLlmEnv,
} from "worldsim";

const llm = resolveLlmEnv();
if (!llm) throw new Error("Set OPENAI_API_KEY or OPENROUTER_API_KEY");

const world = new WorldEngine({
  worldId: "my-team",
  maxTicks: 20,
  llm,
  memoryStore: new InMemoryMemoryStore(),
  graphStore: new InMemoryGraphStore(),
});

world.use(ConsoleLoggerPlugin);

world.addAgent({
  id: "sofia",
  role: "person",
  name: "Sofia",
  iterationsPerTick: 2,
  profile: {
    name: "Sofia",
    personality: ["practical", "stubborn"],
    goals: ["Deliver the project on time"],
  },
  systemPrompt: "You are Sofia, a project manager whose best developer has just left.",
});

await world.start();
```

That is the smallest useful loop: create a world, add at least one person agent, run ticks, inspect logs or attach report/Studio plugins.

## OpenRouter

WorldSim uses an OpenAI-compatible LLM adapter. To run via [OpenRouter](https://openrouter.ai/):

```bash
export OPENROUTER_API_KEY=sk-or-v1-...
export LLM_MODEL=mistralai/mistral-nemo
export OPENROUTER_APP_NAME=worldsim
export OPENROUTER_HTTP_REFERER=https://github.com/francemazzi/worldsim
npx worldsim demo
```

Or programmatically with `resolveLlmEnv()`:

```typescript
import { WorldEngine, resolveLlmEnv } from "worldsim";

const llm = resolveLlmEnv();
if (!llm) throw new Error("Set OPENAI_API_KEY or OPENROUTER_API_KEY");

const world = new WorldEngine({ worldId: "demo", llm, /* ... */ });
```

Supported env vars: `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`, `OPENROUTER_HTTP_REFERER`, `OPENROUTER_APP_NAME`.

If both `OPENROUTER_API_KEY` and `OPENAI_API_KEY` are set, `resolveLlmEnv()` uses OpenRouter. Pass an explicit `llm` config to `WorldEngine` when you want to force another provider.

## Emergence-style cross-vendor integration test

A scaled-down reproduction of the [Emergence World](https://arxiv.org/abs/2606.08367) cross-LLM study runs three parallel micro-worlds (homogeneous model A, homogeneous model B, mixed population) via OpenRouter.

Copy [`.env.example`](https://github.com/francemazzi/worldsim/blob/main/.env.example) to `.env`, set `OPENROUTER_API_KEY`, then:

```bash
npm run test:integration:emergence
```

Optional env vars:

| Variable | Default | Purpose |
| --- | --- | --- |
| `EMERGENCE_MODEL_A` | `google/gemini-2.5-flash` | Model for homogeneous A / half of mixed |
| `EMERGENCE_MODEL_B` | `anthropic/claude-3-haiku` | Model for homogeneous B / other half of mixed |
| `EMERGENCE_MAX_TICKS` | `8` | Simulation length |
| `EMERGENCE_MAX_CONCURRENT` | `2` | Parallel agent cap (rate-limit friendly) |

Without `OPENROUTER_API_KEY` the test suite is skipped automatically.

The test checks that the worlds run. To compare models, use the [emergence study](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#the-emergence-study). It gives each model each role, repeats the runs and has a control without the shock:

```bash
npm run emergence:chart -- --model-a=… --model-b=… --governance=… --max-cost=2 --input-price=0.15 --output-price=0.6
npm run emergence:chart:render   # draws the charts from the saved data, no key needed
```

![Four people on two models: who speaks and what is judged a violation in each tick, before and after a shortage is announced](/emergence-balanced.png)

## What To Build First

| Goal | Start here |
| --- | --- |
| Watch a ready-made scenario | `npx worldsim demo` or `npx worldsim studio` |
| Simulate a company or a team | Copy `examples/office-launch/` |
| Simulate a public policy | Copy `evaluation/scenarios/water-rationing/` |
| Test realistic location/senses behavior | Read [Perception Layer](/perception) and copy `evaluation/scenarios/village-realistic/` |
| Compare legacy vs perception | `npm run eval:compare-perception` |
| Integrate WorldSim in an app | Use `WorldEngine`, stores, plugins and the generated `SimulationReport` |
