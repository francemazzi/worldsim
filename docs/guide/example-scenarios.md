# Example Scenarios

A scenario is a group, its rules and a change. These are ready to run, grouped by what they are about.

## Companies and teams

**The office launch** — The launch moves up from Friday to Wednesday. Two people hear the director, one is told by a colleague, and customer support is too far away. It is the built-in demo:

```bash
npx worldsim demo --offline   # scripted replies, no key
npx worldsim demo             # with a real model
```

[`examples/office-launch`](https://github.com/francemazzi/worldsim/tree/main/examples/office-launch) is a single JSON file, a good one to copy for a team of your own.

**A support team of AI agents** — Two agents, a refund tool and a new rule. It is the [code example of the README](https://github.com/francemazzi/worldsim#build-your-own-world). The [refund office](https://github.com/francemazzi/worldsim/tree/main/evaluation#the-refund-office) measures the same idea over repeated runs.

**Office floor** — 6 people in an open space and in meeting rooms, who hear only what is near them. The CEO talks strategy with the CFO behind a door. Who knows, and who is left out? The prompts are in Italian.

## Communities, markets and public policies

**Community Policy Impact** — 8 villagers face a new water rationing policy. The farmer resists, the mayor defends, the priest mediates, the technologist proposes solutions. Who forms coalitions? Who complies?

**Market Price Shocks** — 10 marketplace agents react when grain prices double overnight. Sellers profit, buyers protest, regulators intervene. Economic reasoning emerges from personality-driven agents.

**Information Cascades** — 12 agents in 4 social groups. A rumor starts with one person. Watch it spread (or not) through the social graph, distorted by each personality along the way.

See [`evaluation/`](https://github.com/francemazzi/worldsim/tree/main/evaluation) for repeatable scenarios with expected behaviors and quality criteria.

### A short example in English

[`examples/water-rationing`](https://github.com/francemazzi/worldsim/tree/main/examples/water-rationing) runs six villagers for five ticks and prints a readable transcript. The animation in the README comes from it. From a clone of the repository, with a free local model:

```bash
npm install && npm run build
ollama pull qwen2.5:7b-instruct-q4_K_M
OPENAI_API_KEY=ollama LLM_BASE_URL=http://localhost:11434/v1 \
  LLM_MODEL=qwen2.5:7b-instruct-q4_K_M npx tsx examples/water-rationing/index.mts
```

Add `--studio` to follow the run in the dashboard. The text changes at every run.

### One reservoir, two ways to share it

[`examples/irrigation-consortium`](https://github.com/francemazzi/worldsim/tree/main/examples/irrigation-consortium) can be checked by hand, because no model takes part. A consortium has a reservoir and two farms of 30 and 10 hectares. The run is repeated from the same past, and from tick 8 the water is shared in equal parts or by area:

```bash
npm install && npm run build
npx tsx examples/irrigation-consortium/index.mts
```

```text
  Cubic metres              no-policy     equal      area
  At the start                 14,000    14,000    14,000
  + inflow                      2,800     2,800     2,800
  - lost to the air               496       496       496
  - to the fields              16,304    15,478    16,127
  = at the end                      0       826       177
  Northern farm, 30 ha         11,884    10,520    12,095
  Southern farm, 10 ha          4,420     4,958     4,032
  Needed and not given          3,528     4,354     3,705
  Below a quarter of need           4         0         0
  Shares contested                  0         7        14
```

At tick 5 only the technician gets the forecast. The southern farm, near the office, hears of it at tick 6, and the northern one at tick 8, with the decision. Tests check in CI that the water balance closes, that no farm knows the forecast before it is delivered, and that the runs are identical up to tick 7.

The temperatures are the recording of a week in Florence that the community demo uses. The consortium, its reservoir and its numbers are made up, and people follow a script: the table shows that the engine does what it says, not how farmers would behave.

## Available scenarios

These are in `evaluation/scenarios/`:

| Scenario | Focus |
| --- | --- |
| `water-rationing` | Community policy impact, governance agent |
| `price-shock` | Market dynamics, economic reasoning |
| `rumor-spread` | Information cascades across social groups. To measure them, use the [rumour experiment](https://github.com/francemazzi/worldsim/tree/main/evaluation#the-rumour-experiment) |
| `village-realistic` | Perception layer, location and senses |
| `enclosure-animals` | Animal needs, non-agent entities |
| `office-floor` | Workplace dynamics with perception |

Run evaluation:

```bash
npm run eval
npm run eval:realistic
npm run eval:compare-perception
```
