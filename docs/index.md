---
layout: home

hero:
  name: WorldSim
  text: Change one thing, see how the group reacts
  tagline: Simulate a company, a community or a team of AI agents in TypeScript.
  actions:
    - theme: brand
      text: Quick Start
      link: /guide/getting-started
    - theme: alt
      text: View on GitHub
      link: https://github.com/francemazzi/worldsim

features:
  - title: LLM-agnostic
    details: OpenAI, Anthropic proxies, Ollama — anything OpenAI-compatible.
  - title: Personality system
    details: Mood, energy, goals, beliefs, and knowledge per agent.
  - title: Realistic perception
    details: Opt-in stimulus/perception/attention/topic/needs stack for physics-aware interactions.
  - title: Social dynamics
    details: Relationship tracking with strength decay and neighborhoods.
  - title: Rule enforcement
    details: Hard/soft rules with a governance agent that blocks what breaks them or, in observe mode, records it.
  - title: Scalability
    details: 1000 agents on a mock model, with concurrency caps, activity scheduling, and token budgets.
---

## What is WorldSim?

WorldSim is a TypeScript library that simulates a group of people or AI agents. You describe who is in the group, what they know and which rules apply. Then you introduce a change and follow who hears about it, what they say and what they do.

| You simulate | Who is in it | What you change | What you look at |
| --- | --- | --- | --- |
| **A company** | Managers, developers, customer support | The launch moves up by two days | Who knows, who is left out |
| **A public policy** | Residents, shopkeepers, the mayor | Water is rationed | Who complies, who protests |
| **A team of AI agents** | A support agent and a finance agent, with tools | Large refunds need an approval | Who follows the rule, where work gets stuck |
| **A team of people** | Five colleagues with different priorities | One of them leaves in the middle of a project | Who takes over, what is forgotten |

The engine is the same for all of them: what changes is the group you describe. The company is the built-in demo, `npx worldsim demo`, and `npx worldsim demo village` is about a public policy. The [example scenarios](/guide/example-scenarios) show what is ready to run.

WorldSim is good for exploring what could happen. It does not predict what real people will do.

## How WorldSim Works

At runtime WorldSim is a loop around five ideas:

| Concept | What it means |
| --- | --- |
| **World** | The container for time, agents, rules, plugins, stores and reports. |
| **Ticks** | Discrete simulation steps. A tick can represent a minute, an hour, a day or any turn in your scenario. |
| **Agents** | LLM-driven actors with personality, mood, energy, memory, goals and optional tools. |
| **Rules** | JSON/PDF instructions evaluated by governance agents, which allow actions, warn about them or block them. |
| **Plugins** | Extension points for logging, reports, Studio, phones, movement, perception, custom tools and domain logic. |

The default interaction model is simple and backward-compatible: agent speech is routed through conversations, neighborhoods, proximity and finally broadcast. For more realistic worlds you can opt into the [perception layer](/perception), where speech and entity events become stimuli that agents must physically perceive before they can react.

| Mode | Use it when | Behavior |
| --- | --- | --- |
| `legacy` (default) | You want classic social simulations and maximum compatibility. | Messages flow through the legacy router and can fall back to broadcast. |
| `perception` | Location, senses, attention and causal threading matter. | Agents only react to perceived stimuli; strict mode can drop unheard speech. |

## What To Build First

| Goal | Start here |
| --- | --- |
| See what it does, with no API key | `npx worldsim demo --offline` |
| Watch a ready-made scenario | `npx worldsim demo` or `npx worldsim studio` |
| Simulate a public policy | Copy `evaluation/scenarios/water-rationing/` |
| Simulate a company or a team | Copy `examples/office-launch/` |
| Test realistic location/senses behavior | Read [Perception Layer](/perception) and copy `evaluation/scenarios/village-realistic/` |
| Compare legacy vs perception | `npm run eval:compare-perception` |
| Integrate WorldSim in an app | Use `WorldEngine`, stores, plugins and the generated `SimulationReport` |

## Key Capabilities

| Feature | Description |
| ------- | ----------- |
| **LLM-agnostic** | OpenAI, Anthropic proxies, Ollama — anything OpenAI-compatible |
| **Personality system** | Mood, energy, goals, beliefs, knowledge per agent |
| **Realistic perception** | Opt-in stimulus/perception/attention/topic/needs stack for physics-aware agent interactions |
| **Social dynamics** | Relationship tracking with strength decay, neighborhoods |
| **Rule enforcement** | Hard/soft rules and a governance agent that blocks violations, or records them with `governance.mode: "observe"` |
| **Scalability** | 1000 agents on a mock model ([measurements](./scaling.md)), with concurrency caps, activity scheduling, token budgets |
| **Zero-config persistence** | In-memory by default; plug in Redis, Neo4j, PostgreSQL for production |
| **Real-time streaming** | Socket.IO events for live dashboards |
| **Simulation reports** | Auto-generated analysis with mood heatmaps and action metrics |
