<p align="center">
  <img src="https://raw.githubusercontent.com/francemazzi/worldsim/main/docs/worldsim_banner.jpg" alt="A crowded beach, drawn in ink, where the people form the word WORLDSIM" width="100%">
</p>

<h1 align="center">WorldSim</h1>

<p align="center">
  <b>Announce a new rule to a village of AI characters.<br>See who complies, who resists and who looks for another way.</b>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/worldsim"><img src="https://img.shields.io/npm/v/worldsim?color=cb3837&label=npm" alt="npm version"></a>
  <a href="https://github.com/francemazzi/worldsim/actions/workflows/ci.yml"><img src="https://github.com/francemazzi/worldsim/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="https://github.com/francemazzi/worldsim/blob/main/LICENSE"><img src="https://img.shields.io/npm/l/worldsim?color=blue" alt="MIT license"></a>
  <a href="https://github.com/francemazzi/worldsim"><img src="https://img.shields.io/github/stars/francemazzi/worldsim?style=social" alt="GitHub stars"></a>
</p>

<p align="center">
  <a href="https://francemazzi.github.io/worldsim/guide/getting-started">Quick start</a> ·
  <a href="https://francemazzi.github.io/worldsim/">Documentation</a> ·
  <a href="https://francemazzi.github.io/worldsim/guide/example-scenarios">Scenarios</a> ·
  <a href="https://francemazzi.github.io/worldsim/ROADMAP">Roadmap</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/francemazzi/worldsim/main/docs/public/water-rationing-demo.gif" alt="Six villagers talk about their day. The mayor announces water rationing and each of them reacts differently." width="100%">
</p>

<p align="center">
  <em>The first two ticks of a real run on a laptop, with WorldSim 1.7 and a local 7B model (qwen2.5), played faster. <a href="https://github.com/francemazzi/worldsim/tree/main/examples/water-rationing">Code</a> · <a href="https://github.com/francemazzi/worldsim/blob/main/docs/public/water-rationing-run.txt">Full transcript</a></em>
</p>

WorldSim is a multi-agent simulation engine for Node.js and TypeScript. You describe the people, the rules and the event. The engine then moves time forward, while the agents talk, act, remember and build relationships.

## Try it

You need Node.js 22 or later.

**Without a model**, in a few seconds, with no API key, network or cost:

```bash
npx worldsim demo --offline
```

```text
  Tick 3. Notice from the mayor: the well is running low. From today each household may draw 50 litres.
  Heard by: Anna, Bruno

         Before      After       Learnt it from      Where they are
  Anna   200 litres  50 litres   the notice, tick 3  square
  Bruno  200 litres  50 litres   the notice, tick 3  bakery, 78 m from the square
  Carla  200 litres  50 litres   Bruno, tick 3       school, 156 m from the square
  Dario  200 litres  200 litres  nobody              hill, 780 m from the square
```

The replies are scripted. The engine decides who hears what, as it does with a real model.

**With OpenAI:**

```bash
OPENAI_API_KEY=sk-... npx worldsim demo
```

**With a local model, free, through [Ollama](https://ollama.com):**

```bash
ollama pull llama3.1:8b
OPENAI_API_KEY=ollama npx worldsim demo --base-url http://localhost:11434/v1 --model llama3.1:8b
```

Both start an Italian village for six ticks and open the Studio dashboard at `http://localhost:4400`, where you can follow each agent. At tick 4 the mayor announces water rationing. The villagers speak Italian. With a local model the run can take many minutes.

## Build your own world

```bash
npm install worldsim
```

Save this as `village.mts` and run it with `npx tsx village.mts`:

```typescript
import { WorldEngine, resolveLlmEnv } from "worldsim";

const llm = resolveLlmEnv(); // reads OPENAI_API_KEY, LLM_BASE_URL and LLM_MODEL
if (!llm) throw new Error("Set OPENAI_API_KEY first");

const world = new WorldEngine({ worldId: "village", maxTicks: 4, llm });

world.addAgent({
  id: "maria",
  role: "person",
  name: "Maria",
  systemPrompt: "You are Maria, a stubborn tomato farmer. Speak in short English sentences.",
});
world.addAgent({
  id: "anthony",
  role: "person",
  name: "Anthony",
  systemPrompt: "You are Anthony, the proud mayor. Speak in short English sentences.",
});

// The event you want to test
world.intervene({
  id: "rationing",
  atTick: 2,
  publicEvent: { text: "Water is rationed from today: 50 litres a day for each household." },
});

world.use({
  name: "transcript",
  version: "1.0.0",
  async onAgentAction(action) {
    console.log(`[tick ${action.tick}] ${action.agentId} (${action.actionType}):`, action.payload);
    return action;
  },
});

await world.start();
```

## What you can do with it

- **Test a rule before you announce it.** Add a policy, a price shock or a rumour at any tick, then read how the group reacts.
- **Give agents limited senses.** With the optional [perception layer](https://francemazzi.github.io/worldsim/perception), agents react only to what they can hear or see from where they are.
- **Enforce rules in code.** A governance agent [blocks an action that breaks a rule](https://francemazzi.github.io/worldsim/guide/creating-scenarios) before it takes effect, or only records it.
- **Trace the causes.** A run can be [recorded](https://francemazzi.github.io/worldsim/guide/run-journal), with its prompts, messages and who perceived what.
- **Look inside.** Studio shows moods, memories, relationships and every event while the world runs.
- **Use the model you want.** Any OpenAI-compatible API works: OpenAI, OpenRouter, Ollama. Each agent can have its own model.
- **Embed it.** It is a library: write plugins, give agents tools, and store data in memory, Redis, Neo4j or PostgreSQL.

WorldSim is good for exploring what could happen and for finding reactions you had not thought of. It does not predict what real people will do.

## Studio

<p align="center">
  <img src="https://raw.githubusercontent.com/francemazzi/worldsim/main/docs/public/studio-agents.png" alt="WorldSim Studio showing the six villagers with their mood, energy and goals" width="100%">
</p>

<p align="center"><em>The same village after five ticks. Maria is frustrated, Marco is irritated and the mayor is proud.</em></p>

## Documentation

| If you want to | Read |
| --- | --- |
| Run your first world | [Quick start](https://francemazzi.github.io/worldsim/guide/getting-started) |
| Write a scenario | [Creating scenarios](https://francemazzi.github.io/worldsim/guide/creating-scenarios) |
| Give agents senses, attention and needs | [Perception layer](https://francemazzi.github.io/worldsim/perception) |
| Add tools, logic or storage | [Plugins](https://francemazzi.github.io/worldsim/plugins) and [persistence](https://francemazzi.github.io/worldsim/persistence) |
| Run many agents | [Scaling, with measurements](https://francemazzi.github.io/worldsim/scaling) |
| Understand the engine | [Architecture](https://francemazzi.github.io/worldsim/architecture) |

## Experiment: does the model change the village?

The same four villagers live under the same rules, and halfway through a shortage is announced. Only the language model behind each of them changes: everyone on model A, everyone on model B, or two on each, in all six ways. The idea comes from [Emergence World](https://arxiv.org/abs/2606.08367) (Akkil et al., 2026).

<p align="center">
  <img src="https://raw.githubusercontent.com/francemazzi/worldsim/main/docs/public/emergence-balanced-overview.png" alt="One village on two models: all agents on model A, all on model B, and two for each model in all six ways. Each model is then compared with itself, alone and in company." width="100%">
</p>

<details>
<summary><b>First result and its limits</b></summary>

<p align="center">
  <img src="https://raw.githubusercontent.com/francemazzi/worldsim/main/docs/public/emergence-balanced.png" alt="People who speak and actions judged as violations over 8 ticks, in worlds with one model and with two. Nobody speaks before the shortage is announced, and almost everybody does after." width="100%">
</p>

- **The announcement changes what the villagers do.** After it they speak in 92–95% of their turns. In the runs without it, in 0–2%.
- **Living with the other model makes no visible difference.** The changes are as large as those between one repetition and the next.
- **Nobody broke a rule**, so the study says nothing about violations.

This is an illustration, with 24 runs with the announcement and 8 without, 4 villagers, 8 ticks and two small models on one computer. It supports no conclusion about models in general. [Method, numbers and all the limits](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#the-emergence-study).

To draw the charts again from the saved data, from a clone of the repository and without a key:

```bash
npm run emergence:chart:render
```

[Data](https://github.com/francemazzi/worldsim/blob/main/docs/public/emergence-balanced.json) · [Run it with your models](https://github.com/francemazzi/worldsim/blob/main/evaluation/README.md#the-emergence-study)

</details>

## Contributing

New scenarios are the easiest way to start: [open an issue](https://github.com/francemazzi/worldsim/issues/new/choose) with a situation you would like to see simulated. The [contributing guide](https://github.com/francemazzi/worldsim/blob/main/CONTRIBUTING.md) covers setup and pull requests.

If WorldSim is useful or fun for you, a [star on GitHub](https://github.com/francemazzi/worldsim) helps other people find it.

## License

[MIT](https://github.com/francemazzi/worldsim/blob/main/LICENSE)
