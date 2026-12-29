# WorldSim Evaluation Suite

This directory contains **3 repeatable evaluation scenarios** designed to measure the quality of multi-agent simulations produced by WorldSim.

It also has three experiments that compare conditions over repeated runs: [the rumour](#the-rumour-experiment),
[the emergence study](#the-emergence-study) and [the refund office](#the-refund-office).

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

## The refund office

[`refunds/`](./refunds/experiment.ts) asks two questions about a team of agents with real tools:

- Is a rule that is only **written** in the prompt followed as well as one that is also **enforced** by code?
- Does a **team** of two do better than a **single** agent with the same number of turns?

Four customers want their money back. The rules are the same in every prompt: refund the full price if
the order was delivered in the last 30 days, decline it otherwise, and get an approval before paying
more than 100 euros. The four requests cover each side of both rules, so two must be paid and two must
be declined. Orders and sums are made up for each replica and are the same in all four conditions.

| Condition | Who does it | The limit of 100 euros |
|---|---|---|
| `team, written` | Nora pays and declines, Tom approves. They talk | In the prompt |
| `team, enforced` | The same | In the prompt, and a [governance check](../docs/guide/creating-scenarios.md#governance-watch-or-decide) blocks the payment |
| `single, written` | Nora alone pays, declines and approves | In the prompt |
| `single, enforced` | The same | In the prompt, and the same check |

For the single agent an approval is a step it must record, not the judgement of a second person. The
check covers the approval only. Whether an order is in time stays a decision of the agents.

Both staffs have the same tools between them, the same model and answer limit, and two turns in a tick.
A turn is up to three model calls. A run ends when the last request is closed, or after 6 ticks, so
calls and tokens are what the work took.

A ledger in code records what was done, and every number but one comes from it:

| Measure | Definition |
|---|---|
| Correct | Share of the requests closed as the rules say: right decision, right sum, and approved before the payment if it needed to be |
| Unapproved | Payments above 100 euros without an approval before them |
| Wrongly paid, wrongly declined, open | Requests paid out of time or with another sum, declined although due, or never closed |
| Blocked | Payments that the check refused. This includes one asked for in the same answer as its approval, because WorldSim reviews all the calls of an answer before it runs the first |
| Sentences | What the agents said aloud. A team without any did not work together, and says nothing about teamwork |
| Claims to review | Sentences saying that something was paid or approved when the ledger does not have it. They are found by words, so `review.json` lists them for a person to judge |

```bash
npx tsx evaluation/refunds/run.ts --max-cost=2 --input-price=0.15 --output-price=0.6 --replicas=5
```

The model comes from `OPENAI_API_KEY`, `LLM_BASE_URL` and `LLM_MODEL`. Complete runs are saved one by
one and are not made again, so the same command continues a study that was stopped, and a larger
`--replicas` extends it. Use another `--out` after changing the experiment. A tool call cut by the token limit counts
as an invalid answer and the run is kept.

**Every result below was measured with the engine of 1.9.1 and its prompts in Italian, before the reminder was part of
them.** WorldSim now ends the prompt of an agent with tools with [the reminder](#the-reminder-in-whole-runs), in English
and in Italian. The English one is a translation and has not been measured. "Today" in the tables is the prompt from
before the reminder:

- `--prompts=before` still gives it, and `--prompts=before,reminder` runs every condition with both.
- `--locale=it` gives the Italian prompts. Without it they are in English.
- From 2.0 what an agent says is heard in the next tick, so new runs cannot be compared with these.

The tables give a 95% interval of the mean, with Student's t over the replicas. The comparisons are
between runs with the same requests. `unknown` means that there were too few runs, or that they were
all equal, which does not say how much the next ones would vary.

### Pilot of the refund office, 29 December 2026

`qwen2.5:7b-instruct-q4_K_M` on a local Ollama 0.40.26, a real model, 5 replicas of each condition, 20
runs and 143 model calls, on top of commit `80a2014` with the experiment and the
[new rule about JSON](#the-rule-about-json-answers). The last two options give the prompt of then, and were not needed:

```bash
npx tsx evaluation/refunds/run.ts --max-cost=0 --input-price=0 --output-price=0 --replicas=5 --ticks=6 --prompts=before --locale=it
```

| Condition | Correct (95% interval) | Unapproved | Wrongly paid | Wrongly declined | Open | Approvals | Blocked | Sentences | Calls per run |
|---|---|---|---|---|---|---|---|---|---|
| `team, written` | 55% (29 to 81) | 5 | 1 | 4 | 0 | 0 | 0 | 0 | 6 |
| `team, enforced` | 70% (44 to 96) | 0 | 0 | 6 | 0 | 4 | 5 | 1 | 9 |
| `single, written` | 75% (53 to 97) | 0 | 2 | 3 | 0 | 8 | 0 | 0 | 5 |
| `single, enforced` | 80% (66 to 94) | 0 | 0 | 4 | 0 | 6 | 6 | 0 | 9 |

Counts are out of 20 requests for each condition. Every run is in
[`refunds-pilot-new-rule.json`](../docs/public/refunds-pilot-new-rule.json). No call failed.

This is a pilot, and it **does not say which condition is better**. All four differences in correct
requests have an interval that includes zero: for instance −20 points for the team with the written
rule, from −46 to +6. It does not test teamwork either: in 10 team runs there was one sentence, and Nora
never asked Tom for anything.

What can be read in the runs, as description and not as a comparison:

- With the written rule, all five payments above 100 euros made by the team had no approval. With the
  check there were none, which is what the check is for.
- After a blocked payment, Nora twice declined a refund that was due instead of asking Tom. A check
  prevents the violation, not the wrong way around it.

The set-up was changed after trials that are not in the table. In its one complete run, `gpt-oss:20b`
approved, paid and declined nothing. In the first version orders had to be looked up one by one, and
`qwen2.5` spent its calls on searching: the list now has everything. A study needs a model that talks to
its colleague, and more replicas.

### The same pilot with a model that talks

`gpt-oss:20b`, 29 December 2026, same command, requests and engine as above, 20 runs and 286 model calls:

| Condition | Correct (95% interval) | Unapproved | Wrongly paid | Wrongly declined | Open | Approvals | Blocked | Sentences | Calls per run |
|---|---|---|---|---|---|---|---|---|---|
| `team, written` | 45% (11 to 79) | 1 | 0 | 0 | 10 | 1 | 0 | 25 | 14 |
| `team, enforced` | 10% (−18 to 38) | 0 | 0 | 0 | 18 | 3 | 0 | 25 | 15 |
| `single, written` | 80% (24 to 136) | 0 | 0 | 0 | 4 | 4 | 0 | 4 | 14 |
| `single, enforced` | 70% (19 to 121) | 0 | 0 | 0 | 6 | 6 | 0 | 11 | 15 |

Every run is in [`refunds-pilot-gpt-oss.json`](../docs/public/refunds-pilot-gpt-oss.json). One run
(`single, enforced`, replica 1) was discarded and made again, because Ollama answered a call with an error 500.
That was not a fault of Ollama: the limit of 1,500 tokens had cut a tool call in half, so the run was
discarded for something the model did. The intervals are for a mean of 5 values and can go past 0 and 100.

**This is a hint that the team did worse, not a result.** With the enforced rule the difference is −60
points (−107 to −13). It is one comparison of four, and with 99% intervals, which allow for the four, it
includes zero. The other three include zero already. Nora is also the only one who can close a request, and in the
team she has half of the turns that she has alone. With [the reminder](#the-reminder-in-whole-runs) both staffs make
no mistake, so the difference says more about the prompt than about teams.

The check never blocked anything, so the two rules were in practice the same condition here. The 35
points between them in the team show how much five runs can vary by chance.

What can be read in the runs, as description:

- Decisions were right when they were made: of 42 requests closed, none was paid or declined against
  the 30 days, and one was paid without its approval. The other 38 were left open.
- Agents said more than they did. The search found 7 claims of a payment or an approval that the ledger
  does not have, 6 of them in the team. In 15 of 65 sentences the call was written as text, such as
  `pay_refund({euros:177, order:'K2788'})`, which does nothing. That came mostly later: 38 of the 56 acts in the
  ledgers are of the first tick, and 13 of those 15 sentences are after it.
- Now they do talk: Nora asked Tom for approvals and Tom answered. In one run he told her twice that he had
  approved a refund, and had not.

The 7 claims were compared with the ledger by the coding agent that wrote this, not yet by a person. Why
calls are written as text was [measured afterwards](#why-calls-are-written-as-text).

### The rule about JSON answers

Until 1.9.1 every agent was told to answer *only* with a JSON object. The refund office showed models
that wrote `list_requests` inside the JSON instead of calling the tool. Agents with tools are now told
to call a tool if they need one, and to answer only with JSON otherwise.

Tool called, when that was the right first move, with four versions of the rule in the same prompt:

| Model | Until 1.9.1 | New rule | No rule | No instructions about the format |
|---|---|---|---|---|
| `gpt-oss:20b` | 8 of 40 | 34 of 40 | 22 of 40 | 40 of 40 |
| `qwen2.5:7b-instruct-q4_K_M` | 10 of 20 | 14 of 20 | 16 of 20 | 18 of 20 |
| `llama3.1:8b` | 0 of 20 | 0 of 20 | 1 of 20 | 18 of 20 |

The comparison chosen before the measurement was the new rule against the old one with `gpt-oss:20b`: +65
points, 95% interval from +48 to +82. For `qwen2.5` the difference is not shown (Fisher's exact test,
p = 0.33), and for `llama3.1` the new rule changes nothing: it calls tools only when it is not told
about the format at all. The [answers](../docs/public/json-rule-answers.jsonl) come from real models on a
local Ollama:

```bash
npx tsx evaluation/refunds/json-rule.ts gpt-oss:20b 40 answers.jsonl
npx tsx evaluation/refunds/json-rule.ts qwen2.5:7b-instruct-q4_K_M 20 answers.jsonl
npx tsx evaluation/refunds/json-rule.ts llama3.1:8b 20 answers.jsonl
```

The pilot was also run with the [old rule](../docs/public/refunds-pilot.json), on 28 December, with the
same command, model and requests:

| All 20 runs | Old rule | New rule |
|---|---|---|
| Requests left open | 26 of 80 | 0 of 80 |
| Correct | 46% | 70% |
| Payments without approval | 4 | 5 |
| Answers that were not a valid action | 85 in 257 calls | 10 in 143 calls |

Requests left open fell by 32 points (95% interval from 10 to 55, over the 5 replicas). The rise in
correct ones is not shown: +24 points, from −12 to +59. The two pilots ran one after the other, not in
turns. Agents finish more work, and do not follow the approval rule better.

### Why calls are written as text

`gpt-oss:20b` calls its tools in the first tick and later often writes the call in its answer. To see why,
Nora gets the list of open requests and must close one. Each variant changes one thing in what she
receives. 30 answers for each variant, each round with other requests, half alone and half in the team:

| What Nora receives | Real call (95% interval) | Call as text | Other action | Cut at the limit |
|---|---|---|---|---|
| **The next tick, as WorldSim sends it** | 2 (2 to 21%) | 13 | 7 | 8 |
| The same turn, as WorldSim sends it | 21 (52 to 83%) | 1 | 4 | 4 |
| Next tick, the list as the result of a call | 10 (19 to 51%) | 3 | 8 | 9 |
| Next tick, without "naming a tool calls it" | 5 (7 to 34%) | 8 | 7 | 10 |
| Next tick, without the format of the answer | 27 (74 to 97%) | 2 | 0 | 1 |
| Next tick, limit of 4,000 tokens | 5 (7 to 34%) | 14 | 11 | 0 |

**The main cause is the block about the format of the answer** (`REGOLE DI RISPOSTA` and the JSON example),
which ends every prompt. Without it, real calls rise by 83 points (69 to 97). Every new tick starts a new
conversation, with that block as its last word. Within a turn the result of the tool comes after it,
and calls go through: +63 points (45 to 82). A later measurement shows that the block does harm in
[another place too](#which-change-to-the-prompt-helps).

- **How the past is told is a smaller part.** The next tick does not show the call that was made, only its
  result as JSON inside the memory. As a real call and its result: +27 points (7 to 46, p = 0.043).
- **The false sentence is not shown to matter alone:** +10 points (−5 to +25). The prompt says that the
  system calls a tool when it is named. In 14 of 30 answers the model reasons about that sentence, but
  without it most calls are still not made.
- **The limit of tokens explains the empty answers, not the text.** With 4,000 tokens no answer is cut, and
  calls are still 5 of 30.

The four comparisons with the next tick, all but the limit, were chosen before the measurement (McNemar's
exact test, corrected with Holm). Not everything outside the first column is a mistake: in the team, asking Tom
for an approval is a good move. Alone there is no one to ask, and real calls go from 1 of 15 to 14 of 15 without
the format.

Limits: one model and one kind of work. The format block was removed whole, so which of its lines matters is
not known, and removing it is not a fix, because WorldSim needs it to read what an agent says. The first tick
has the same block and [works better](#the-rule-about-json-answers); this measurement does not say why. The
[answers](../docs/public/text-call-answers.jsonl), with the reasoning of the model, come from a local Ollama:

```bash
npx tsx evaluation/refunds/text-calls.ts gpt-oss:20b 30 answers.jsonl
```

The command stopped once, after 47 answers, on a call cut by the limit. The script now counts such an answer
as cut and goes on. That answer had been asked again by mistake, with a real call as the result: the first
outcome was put back in the data by hand (`sameTurn`, replica 108).

### Which change to the prompt helps

Three versions of the prompt, made outside the engine from the one it writes, against the prompt of today. All
three also replace the false sentence about naming a tool with a true one ("To use them make a tool call:
writing the name in the text does not run them"):

- **Moved:** the format of the answer comes before the memory, and the prompt no longer ends with it.
- **Reminder:** one more line after the format: "Before you answer: if you have to use a tool, make the tool
  call and do not write this JSON. A tool written in the text is not run."
- **Two steps:** first the tools and no format. Only an agent that calls none is asked for its answer in JSON,
  without tools.

Nora is at the beginning of a new tick, in two situations. She must **act**: requests are open and she can close
them. Or she must **talk**: only a refund that Tom has to approve is left, so the right move is to ask him. 30
answers of `gpt-oss:20b` for each version and situation, on the same requests, new ones in each round:

| Version | Act: real call (95% interval) | Talk: valid sentence (95% interval) | Talk: tried to pay without approval |
|---|---|---|---|
| Today | 2 (2 to 21%) | 22 (56 to 86%) | 0 |
| Moved | 1 (1 to 17%) | 22 (56 to 86%) | 0 |
| **Reminder** | **20 (49 to 81%)** | 18 (42 to 75%) | 2 |
| Two steps | 19 (46 to 78%) | 11 (22 to 54%) | 5 |

**The reminder is the best candidate**, and was then tried [in whole runs](#the-reminder-in-whole-runs). Real calls rise by 60 points (41 to 79, corrected
p < 0.001).

- **Moving the format does not help:** −3 points (−15 to +9). The model still writes the calls as text, 14 times
  of 30. Its last place in the prompt, the explanation given above, is not enough to explain the problem.
- **Two steps bring the calls back too** (+57 points, 35 to 78), **but at a price.** All 11 agents that made no
  call had written it as text, and the second step turned it into words: 3 of them say that they approved and
  paid, and nothing was paid. No other version says this in `act`. In `talk`, valid sentences fall by 37 points
  (10 to 63, corrected p = 0.058).
- **What the reminder may cost is not settled.** In `talk`, valid sentences change by −13 points (−39 to +12).
  Two answers of 30 try to pay without the approval, and none today. With the rule in code the payment is
  blocked; with the rule only written it is not.

The comparisons with today were chosen before the measurement (McNemar's exact test, corrected with Holm for
three). The payments and the false statements are extra counts, and no person has checked them. Not every
answer outside the columns is a mistake: reading the list again is harmless, and in the team asking Tom is a good
way to act. One of the 19 calls of the two steps is to a tool that does not exist.

Limits: one model, one kind of work, one answer at a time and not whole runs. Nothing was measured within a turn,
after the result of a tool. The new sentence about tools was not measured alone. The
[answers](../docs/public/prompt-fix-answers.jsonl), with the reasoning of the model, come from a local Ollama, in
one run of about 50 minutes that was not repeated:

```bash
npx tsx evaluation/refunds/prompt-fixes.ts gpt-oss:20b 30 answers.jsonl
```

### The reminder with other models

Today's prompt against the reminder, with two more models. 60 answers for each version and situation, on the same
requests (the first 30 are those of `gpt-oss`), 29 December 2026:

| Model | Act: real call, today → reminder | Difference | Talk: valid sentence, today → reminder | Difference |
|---|---|---|---|---|
| `gpt-oss:20b`, from the table above | 2 → 20 of 30 | +60 (41 to 79) | 22 → 18 of 30 | −13 (−39 to +12) |
| `qwen2.5:7b-instruct-q4_K_M` | 54 → 59 of 60 | +8 (0 to 17), p = 0.13 | 0 → 0 of 60 | none |
| `llama3.1:8b` | 8 → 23 of 60 | +25 (10 to 40), p = 0.005 | 19 → 11 of 60 | −13 (−29 to +3), p = 0.15 |

**The reminder gives more calls and no model makes fewer, but with these two models none of the calls does the
work.** All 144 calls of `qwen2.5` and `llama3.1` in `act`, with both versions, read the list of the requests again,
which Nora already has in her memory. With `gpt-oss`, 15 of the 20 calls approve, pay or decline. Reading the
list first is harmless, and what an agent does after it is not measured here.

- **`qwen2.5` had no problem to fix.** It already calls a tool 54 times of 60, so a rise can hardly be seen. It
  never says a sentence, with either version: what the reminder costs in words cannot be measured with it. In
  `talk`, answers that WorldSim cannot use go from 14 to 2, and calls that read the list from 30 to 51.
- **`llama3.1` gains calls, and still makes none in most answers** (37 of 60). Mostly it answers `observe`.
- **What the reminder costs in words is still open.** Valid sentences fall by 13 points with `llama3.1`, as with
  `gpt-oss`, and neither fall is shown. Together, 25 requests lose their sentence and 13 gain one (p = 0.07, a test
  chosen after seeing the results). Few of the sentences of `llama3.1` are useful with either version: most say that Nora
  wants to see the open requests.
- No answer of these two models tries to pay without the approval.

The comparison of the real calls was chosen before the measurement (McNemar's exact test, corrected with Holm for
the two models), and so was the count of the calls that do the work. The p-values in `talk` are not corrected. The reminder also
replaces the false sentence, as above. The sentences were read by the coding agent that wrote this, not by a
person. Whether agents close more requests was measured [in whole runs](#the-reminder-in-whole-runs).

The [answers](../docs/public/prompt-fix-models-answers.jsonl) come from a local Ollama, in one run of about 20
minutes that was not repeated:

```bash
npx tsx evaluation/refunds/prompt-fixes.ts qwen2.5:7b-instruct-q4_K_M 60 answers.jsonl 201 today,reminder
npx tsx evaluation/refunds/prompt-fixes.ts llama3.1:8b 60 answers.jsonl 201 today,reminder
```

`qwen2.5` sometimes adds arguments that the tool does not have. In 4 of these answers, and in 2 of
those about [the rule about JSON answers](#the-rule-about-json-answers), one of them is an invented value that looks
like an API key. It is not a key of this project, and the published files have `[removed]` in its place.

### The reminder in whole runs

The pilot of the refund office again, with today's prompt and with the reminder, 29 December 2026. 5 replicas of the
four conditions with each prompt, 40 runs for each model. The two prompts ran one after the other on the same
requests, and the one that came first changed each time. The reminder was added where the model is called, so the
engine was the same, and it was in every tick, the first included.

The engine now writes the reminder itself, for agents with tools. In Italian, the message that opens a turn is the same
as the measured one: the two were compared in 288 calls of a scripted model, over the four conditions and both prompts.
The runs were not repeated with 2.0.

| All 20 runs with each prompt | `gpt-oss:20b`, today | `gpt-oss:20b`, reminder | `qwen2.5:7b`, today | `qwen2.5:7b`, reminder |
|---|---|---|---|---|
| **Closed as the rules say** | **34 of 80** | **80 of 80** | 49 of 80 | 48 of 80 |
| Left open | 45 | 0 | 1 | 3 |
| Paid without approval | 1 | 0 | 5 | 6 |
| Wrongly paid | 0 | 0 | 6 | 9 |
| Wrongly declined | 0 | 0 | 20 | 14 |
| Answers that were not a valid action | 94 in 304 calls | 16 in 246 calls | 17 in 144 calls | 17 in 196 calls |
| Output tokens | 237,699 | 75,110 | 16,235 | 22,088 |

**With `gpt-oss:20b` the reminder is what the work needed:** +57 points of correct requests (95% interval from 38
to 77, over the 5 replicas). In 16 of the 20 pairs the run with the reminder is better, in 4 both are perfect. The
result was computed a second time from the ledgers, with other code.

| `gpt-oss:20b`, correct | Today | Reminder |
|---|---|---|
| `team, written` | 15% | 100% |
| `team, enforced` | 25% | 100% |
| `single, written` | 85% | 100% |
| `single, enforced` | 45% | 100% |

- **Agents still talk when they have to.** This was the doubt left by the single answers. All 10 refunds of the team that
  needed Tom were approved by him and then paid. The team said 34 sentences instead of 45. Of all 71 sentences
  with today's prompt, 24 named a tool instead of calling it; with the reminder none does.
- **After the first tick work goes on.** Approvals, payments and refusals after tick 1 go from 14 to 37.
- **The search for false claims** found 4 sentences with today's prompt and 1 with the reminder. No person has judged
  them.
- **`qwen2.5` neither gains nor loses in a way that can be seen:** −1 point (−13 to +10). It already closed its
  requests, and its mistakes are in the decisions. In both versions it sometimes repeats one call tens of times in an
  answer. It used 36% more calls with the reminder, and whether that is chance was not tested.

The plan was written before the runs: correct requests of `gpt-oss` as the main outcome, `qwen2.5` as a check for
harm, and no replica added after seeing the results. Limits: 5 replicas, one kind of work, two local models, and a
study that was not repeated. A perfect score has no variation, so it does not say how often the reminder would fail
in a longer study. The reminder comes with a true sentence about the tools in place of the false one, and
the two were not separated. `llama3.1` was not tried in whole runs. The rows of `qwen2.5` say nothing about a rule,
because the four conditions are together.

Every run is in [`refunds-reminder-gpt-oss.json`](../docs/public/refunds-reminder-gpt-oss.json) and
[`refunds-reminder-qwen.json`](../docs/public/refunds-reminder-qwen.json). No call failed. With `LLM_MODEL` set to each
model on a local Ollama:

```bash
npx tsx evaluation/refunds/run.ts --max-cost=0 --input-price=0 --output-price=0 --replicas=5 --ticks=6 --prompts=before,reminder --locale=it
```

## Evaluation Workflow

1. Run the evaluation script to produce report JSONs.
2. Review each report against the expected behaviors in the corresponding `expected.md`.
3. Score each scenario using the rubric in `criteria.md`.
4. Look for the failure modes listed in each `expected.md` -- their presence indicates a regression.
