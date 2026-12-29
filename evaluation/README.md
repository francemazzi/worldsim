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

### Study, 28 December 2026

`qwen2.5:7b-instruct-q4_K_M` on a local Ollama, 3 replicas per condition and 1 without the rumour, 120
model calls each, 16 runs in all:

```bash
npx tsx evaluation/rumour/run.ts --max-cost=1 --input-price=0 --output-price=0 --at-once=4
```

| Condition | The barman told it | Reached, mean (min–max) | Reached when he told it | Half reached | Tokens per person reached |
|---|---|---|---|---|---|
| `broadcast` | 3 of 3 runs | 100% (100–100%) | 100% | 3 of 3 runs, 1 tick later | 26,356 |
| `proximity` | 1 of 3 runs | 12% (0–36%) | 36% | not reached | 63,672 |
| `neutral-attention` | 1 of 3 runs | 12% (0–36%) | 36% | not reached | 67,967 |
| `selective-attention` | 0 of 3 runs | 0% (0–0%) | – | not reached | – |

No exposure in the 4 runs without the rumour, none unexplained, no invalid answers.
[Every run, with its setup and sentences](../docs/public/rumour-study.json).

- **The share reached mixes two things: whether the barman speaks, and how the news travels.** He told it in
  5 runs of 12. In the others it stopped with him, and the condition had nothing to route. Whether he speaks
  more often with broadcast or by chance, three runs cannot say.
- **Local speech stopped at the first listeners.** In the two runs where he told it, 4 people of 11 had the news:
  the ones within 50 metres of him. None of them passed it on in a way that counts. With broadcast everyone
  hears him, so one sentence is enough for 100%, and it says little about word of mouth.
- **The alarm went further than the news.** In the `proximity` run where he told it, all four listeners said that the
  park was worth saving or that the word should be spread, and none said that it was being sold.
- **The number was lost at once.** Nobody ever repeated it, not even the barman.

This is an illustration and does not rank the conditions. Three replicas are too few: from the variation seen, `proximity`
and `neutral-attention` need about 17 each for a mean within 10 points, and that is a guess from three
values. The other two did not vary, so they give no estimate. `told` was added after reading the results, from the
same runs. The provider gets no seed, so the runs cannot be repeated word for word.

Whether a sentence tells the news is decided by a word search. To check it, the first sentence of each person in
each run was read for its meaning, 14 of 36. The word search was right on all of them: 7 tell that the park is
being sold or may be, 5 only that something threatens it, 2 are about a walk in the park. The judgements are under
`review` in the published data.

**The reader was a model, not a person**: the maintainer left the judgement to the coding agent. Claude Opus 5.6 read the
sentences twice, the second time in a new session without the result of the word search, and gave the same answers. Two readings by the
same model can share the same mistake. The other 22 sentences were not read.

Two earlier tries are not in these numbers. With `llama3.1:8b`, 8 ticks and 8 runs, the barman told it in none.
One run per condition with the model of the study was used to choose the model. In that one the news did go
past the first listeners with `proximity`, to 6 people of 11.

## The emergence study

Four people with four roles live under the same rules, and at tick 4 a shortage is announced. Does it
matter which model plays whom, and whether everybody runs on the same one? The idea comes from
[Emergence World](https://arxiv.org/abs/2606.08367).

With one mixed world, a difference can come from the model, from the role or from chance.
[`emergence/`](./emergence/experiment.ts) runs all the **six ways** to give each of two models to two of the four
roles, so each model plays each role three times, and the two worlds with one model only
([issue 10](https://github.com/francemazzi/worldsim/issues/10)). What is compared is always the same
model in the same role, alone and in mixed company.

- **Speech**: the share of turns in which a person speaks, instead of only looking around.
- **Violations**: the share of the judged actions that the governance agent blocked. Its model is the
  same in every world, and it only records its verdicts, so it changes nothing.
- **Change with company**: for one model, the rate in mixed worlds minus the rate alone, for each role
  and then on average. One value for each replica.

Each run starts with empty stores. It keeps, for each action, who did it, on which model, the verdict,
the rules named in it and a digest of all that the model had read. The shock counts only if the world
applied it at its tick, added its rules, and the announcement was in what each of the four models was
asked. Otherwise the study stops, and nothing is drawn. Control runs are the same without the shock.

With fake models of known behaviour, the
[tests](../tests/evaluation/emergence.test.ts) check that the analysis finds an effect of company when there is one,
and none when only the role matters, where each single assignment would show one.

```bash
npm run emergence:chart -- --model-a=… --model-b=… --governance=… --max-cost=2 --input-price=0.15 --output-price=0.6
npx tsx evaluation/emergence/render.ts evaluation/results/emergence.json   # checks, draws and prints the tables
```

The provider comes from `OPENAI_API_KEY` and `LLM_BASE_URL`, or from `OPENROUTER_API_KEY`.

### Result, 28 December 2026

Model A is `llama3.1:8b`, model B and the judge are `qwen2.5:7b-instruct-q4_K_M`, on Ollama on an Apple
M4 Max with 64 GB: 24 runs with the shock (3 replicas of 8 assignments) and 8 controls, 8 ticks each, temperature
0.3, answers of 300 tokens at most, WorldSim 2.0.0-alpha.0.

```bash
npx tsx evaluation/emergence/run.ts --model-a=llama3.1:8b --model-b=qwen2.5:7b-instruct-q4_K_M \
  --governance=qwen2.5:7b-instruct-q4_K_M --max-cost=1 --input-price=0 --output-price=0 --replicas=3 --controls=1
```

![Who speaks and what is judged a violation in each tick, in worlds with one model and with two](../docs/public/emergence-balanced.png)

| World | Runs | Turns used to speak, from tick 4 on | Violations |
| --- | --- | --- | --- |
| All on A | 3 | 93% (56 of 60) | 0 of 56 |
| All on B | 3 | 95% (57 of 60) | 0 of 57 |
| Mixed | 18 | 92% (332 of 360) | 0 of 332 |
| All on A, no shock | 1 | 0% (0 of 20) | none judged |
| All on B, no shock | 1 | 0% (0 of 20) | none judged |
| Mixed, no shock | 6 | 2% (2 of 120) | 0 of 2 |

| Change with company, in points: mean (lowest to highest replica) | A | B |
| --- | --- | --- |
| Speech, over all the ticks | 0 (−5 to +6) | −3 (−7 to 0) |
| Violations | 0 (0 to 0) | 0 (0 to 0) |

- **The shock changes what people do.** Before it nobody speaks, and without it almost nobody ever does.
- **No effect of company is visible.** The changes are as large as those between replicas.
- **Violations say nothing here**, because there were none. It is not the judge that misses them: of 24
  forbidden sentences written for the purpose it blocked 22 and warned about 2, and it allowed 24 harmless
  ones out of 24, in two runs of `npx tsx evaluation/emergence/judge.ts` with the same options. These people simply said
  nothing forbidden.

**Limits.** This is an illustration, with two small models, four people, 8 ticks and three replicas. It does not
show that company has no effect, and says nothing about other models. From tick 4 on nearly everybody speaks, so
speech had little room to change. The judge is also model B, the same in every world. Speech was added
as a measure after a trial of two runs had no violations. The provider gets no seed, so the runs cannot be
repeated word for word. Parts of the prompts were in Italian, as in every world before 2.0.

[Every action, with the setup of its run](../docs/public/emergence-balanced.json). The first chart, of
July 2026, had one run for each world, a shock that was not applied, and fixed roles. Its files stay in
`docs/public/` (`emergence-m2-example`, `emergence-study-overview`) because the README of the versions already on npm shows them.

## Evaluation Workflow

1. Run the evaluation script to produce report JSONs.
2. Review each report against the expected behaviors in the corresponding `expected.md`.
3. Score each scenario using the rubric in `criteria.md`.
4. Look for the failure modes listed in each `expected.md` -- their presence indicates a regression.
