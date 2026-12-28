# Example Scenarios

**Community Policy Impact** — 8 villagers face a new water rationing policy. The farmer resists, the mayor defends, the priest mediates, the technologist proposes solutions. Who forms coalitions? Who complies?

**Market Price Shocks** — 10 marketplace agents react when grain prices double overnight. Sellers profit, buyers protest, regulators intervene. Economic reasoning emerges from personality-driven agents.

**Information Cascades** — 12 agents in 4 social groups. A rumor starts with one person. Watch it spread (or not) through the social graph, distorted by each personality along the way.

See [`evaluation/`](https://github.com/francemazzi/worldsim/tree/main/evaluation) for repeatable scenarios with expected behaviors and quality criteria.

## A short example in English

[`examples/water-rationing`](https://github.com/francemazzi/worldsim/tree/main/examples/water-rationing) runs six villagers for five ticks and prints a readable transcript. The animation in the README comes from it. From a clone of the repository, with a free local model:

```bash
npm install && npm run build
ollama pull qwen2.5:7b-instruct-q4_K_M
OPENAI_API_KEY=ollama LLM_BASE_URL=http://localhost:11434/v1 \
  LLM_MODEL=qwen2.5:7b-instruct-q4_K_M npx tsx examples/water-rationing/index.mts
```

Add `--studio` to follow the run in the dashboard. The text changes at every run.

## Available scenarios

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
