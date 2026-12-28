# WorldSim Evaluation Suite

This directory contains **3 repeatable evaluation scenarios** designed to measure the quality of multi-agent simulations produced by WorldSim.

## Methodology

Each scenario follows a consistent structure:

1. **Input Configuration** (`scenario.json`) -- A declarative scenario file with agents, rules, triggers, and timing parameters. These are fed directly into `WorldEngine`.

2. **Expected Behaviors** (`expected.md`) -- A per-agent breakdown of what _should_ happen when the simulation runs correctly. This serves as a qualitative rubric for human review and as a reference for automated checks.

3. **Quality Criteria** (`../criteria.md`) -- A shared rubric applied across all scenarios covering personality consistency, rule awareness, social coherence, coalition formation, and narrative emergence.

4. **Failure Modes** -- Each `expected.md` also lists specific failure modes: patterns that indicate the simulation is broken or degenerate.

## Scenarios

### Policy / market scenarios (legacy routing)

| Scenario | Agents | Ticks | Trigger | Theme |
|---|---|---|---|---|
| `water-rationing` | 8 | 30 | Tick 10: water rationing policy | Community under resource pressure |
| `price-shock` | 10 | 25 | Tick 8: grain price doubles | Marketplace economic disruption |
| `rumor-spread` | 12 | 30 | Tick 5: false rumor introduced | Information propagation through social groups |

### Realistic-perception scenarios (perception layer on)

| Scenario | Agents | Ticks | Theme |
|---|---|---|---|
| `village-realistic` | 4 | 25 | Piazza/bar/casa: only co-located agents hear each other |
| `enclosure-animals` | 4 | 20 | Wolves and prey communicating via sound + smell |
| `office-floor` | 6 | 30 | Open space + meeting rooms reproduced through geography only |

These scenarios opt in to the [perception layer](../docs/perception.md):
each `speak` becomes a stimulus filtered by senses and distance. They
also auto-attach the `NeedsSatisfierPlugin` so decay is balanced by
in-scenario actions.

## Running

```bash
# Run all scenarios
npm run eval

# Run a single (legacy) scenario
npx tsx evaluation/run-evaluation.ts water-rationing

# Run a single realistic scenario
npm run eval:realistic
# or
npx tsx evaluation/run-evaluation.ts village-realistic

# Side-by-side legacy vs perception comparison (runs the LLM TWICE)
npm run eval:compare-perception
# or
npx tsx evaluation/compare-perception.ts office-floor
```

Results are written to `evaluation/results/{scenario-name}.json` as full
`SimulationReport` objects. The comparison runner additionally produces
`{scenario-name}-legacy.json` and `{scenario-name}-perception.json`.

## Perception comparison

`compare-perception.ts` runs the same scenario twice — once forced into
legacy mode, once with the perception layer on — and prints a delta
table covering:

- `Total speaks` (raw verbal output)
- `Total tokens` (LLM cost)
- `Reply rate` (in-thread responses)
- `Causal coherence` (fraction of speeches that follow a previous one)
- `Silence ratio` (`perceive` vs `speak` actions)
- `Avg participants/topic`

What to expect when the perception layer is doing its job:

- **`Total speaks` drops** — agents don't reply when nothing reaches
  their senses; silence becomes a valid outcome.
- **`Causal coherence` rises** — speeches that *do* happen are
  threaded inside topics, so the conversation no longer drifts.
- **`Silence ratio` rises** — passive `perceive` actions replace forced
  monologues at zero token cost.
- **`Reply rate` may drop** if the scenario placed agents far apart on
  purpose. Read the diff together with the per-agent breakdown.

## The rumour experiment

`rumor-spread` is a story: its prompts tell some people to spread gossip and others to doubt it, so
it cannot show how news travels. [`rumour/`](./rumour/experiment.ts) is the experiment for that.

Twelve people stand along a street in four groups and hear each other within 50 metres. Three of the
groups are in earshot of the next one. Two teachers at the school hear only the caretaker, who
stands halfway to the bar. At tick 5 the barman alone gets a piece of news with a file number made
up for that replica. No prompt mentions it or says how to treat news, and nobody has tools, so
nobody moves.

The same people, prompts, model, horizon and answer limit run under four conditions:

| Condition | Mode | Who gets what someone says |
|---|---|---|
| `broadcast` | legacy | Everyone |
| `proximity` | legacy | People within 50 metres |
| `neutral-attention` | perception | People within 50 metres, who notice everything |
| `selective-attention` | perception | People within 50 metres, who notice at most two things, and only what stands out for them |

People act one at a time, in the same order. In legacy mode, speech reaches only those who act later
in the same tick ([ADR 006](../docs/adr/006-two-phase-tick-delivery.md)), so in the first two
conditions the order is part of the result. They cannot be compared with the other two on routing alone.

For each person the experiment records the first delivery and who it came from, the first prompt that
had the news and the first with its number, the first time they passed it on and whom they named, and
the first related act. The news counts in any version: a sentence carries it if somebody who had it
said that the park is being sold, or gave the number. An
exposure that cannot be traced back to the barman is reported as `unexplained`, and means that a run is
not valid. Diffusion counts the people who read the news. Distortion counts, among the sentences
that told it, those without the number or with another one. The two are separate, and the second is only
a count: `review.json` lists every sentence for a person to judge.

```bash
npx tsx evaluation/rumour/run.ts --max-cost=2 --input-price=0.15 --output-price=0.6
```

The model comes from `OPENAI_API_KEY`, `LLM_BASE_URL` and `LLM_MODEL`. The run stops before it can cost
more than the limit. With 0 for both prices it runs on a local model.

### Pilot, 28 December 2026

`llama3.1:8b` on a local Ollama, 8 ticks, 2 replicas per condition and 1 without the rumour, 96 model
calls each, 12 runs in all:

```bash
npx tsx evaluation/rumour/run.ts --max-cost=1 --input-price=0 --output-price=0 --replicas=2 --controls=1 --ticks=8
```

| Condition | Runs | Reached | Half reached | Invalid answers | Exposures without the rumour |
|---|---|---|---|---|---|
| `broadcast` | 2 | 0% | 0 of 2 runs | 2% | 0 |
| `proximity` | 2 | 0% | 0 of 2 runs | 1% | 0 |
| `neutral-attention` | 2 | 0% | 0 of 2 runs | 0% | 0 |
| `selective-attention` | 2 | 0% | 0 of 2 runs | 1% | 0 |

The barman read the news in all 8 runs and told it in none. Once he said that he could not believe it
about the park, without saying what had happened, which does not count as telling. So the pilot says
**nothing about the four conditions**: the news never left the first person. It is not evidence that
they are equal. Distortion has no value, no person has reviewed any sentence, and with no variation
between runs the pilot cannot tell how many replicas a study needs.

What it does show is that the instrument holds with a real model: no hint before the rumour, no
exposure without it, none unexplained.

In a trial with the same model, before the measure was final, the barman did ask around about the
sale, without the number. That run is not in the table. It is the reason why the news is followed in
any version. A study needs a model or a horizon with which people talk about what they hear. The
prompts must not ask them to, or the result would be written in them.

## Evaluation Workflow

1. Run the evaluation script to produce report JSONs.
2. Review each report against the expected behaviors in the corresponding `expected.md`.
3. Score each scenario using the rubric in `criteria.md`.
4. Look for the failure modes listed in each `expected.md` -- their presence indicates a regression.
