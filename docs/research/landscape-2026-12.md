# Landscape review — December 2026

Where WorldSim stands among multi-agent social simulators, what it lacks, and what to take from the literature. Sources were read on 23 December 2026. Items marked † were seen only in search results; papers marked ‡ were read only as an abstract. Read them properly before relying on them.

## In short

- **Perception is the real differentiator.** None of the eight systems reviewed in depth documents a pipeline that goes from separate senses with attenuation, through salience and an attention budget, to topics and needs. MineLand comes closest and is archived.
- **Evidence is the real gap.** The strongest competitors compare results with human data, psychometric scales or real mobility data. WorldSim has no repeated runs and no baselines, and its [published metrics and chart](../audits/2026-12-audit.md#evidence-and-claims) do not support conclusions yet.
- **TypeScript is a niche, not a moat.** AI Town is far more popular with thinner cognition. [Paracosm](https://github.com/framerslab/paracosm) is small, but its README already offers seeds, replay, snapshots and forks in TypeScript.
- **"Many agents" is not a position to defend.** Others report 10,000 agents and more. "Few agents, realistic perception, inspectable causes" is defensible.

## Competitors

| System | World and outcomes | Perception | Memory | Reported scale | Validation | Status and licence |
|---|---|---|---|---|---|---|
| **WorldSim** | Mostly text; no conserved state | Senses, distance, salience, budget, topics, needs | Recent actions, optional vectors | Benchmark not working | None yet | TypeScript, MIT |
| [AgentSociety](https://arxiv.org/abs/2502.08691) | Coded city, social network and economy | Queries to environment APIs | Profile, status, event stream | 10k agents, 5M interactions | Hurricane mobility, UBI, polarisation | Python, Apache-2.0, legacy |
| [AgentSociety 2](https://arxiv.org/abs/2607.11895) | Modules called through generated code | `observe` on every module | Workspace, tiered compression | States up to 10k agents; overhead measured with 100 | Seven studies | Python, active |
| [Concordia](https://github.com/google-deepmind/concordia) | LLM Game Master, optional coded parts | Free-text observations | Associative, formative | — | Component library | Python, Apache-2.0, active |
| [Concordia Island](https://arxiv.org/abs/2612.16981) | Game Master, optional nightly market | Same place only | Working memory, journal | 100 agents per condition, in groups of 20 | Psychometric scales, shocked and control groups | Part of Concordia |
| [Generative Agents](https://arxiv.org/abs/2304.03442) | LLM-described object states | Vision radius, nearest 3 events | Recency, importance, relevance, reflection | 25 agents, 2 days | 100 human raters, ablations | Python, unmaintained |
| [Emergence World](https://arxiv.org/abs/2606.08367) | Tools checked by the engine | Hearing range, up to 4 listeners | Three memory systems | 10 agents per world, 15 days | Indicators from database records, single runs | Engine not public; materials CC BY-NC 4.0 |
| [AI Town](https://github.com/a16z-infra/ai-town) | Deterministic engine, LLM for dialogue | Nearest free player | Vector summaries, reflection | — | None found | TypeScript, MIT, active |
| [TinyTroupe](https://github.com/microsoft/TinyTroupe) | Action handlers, no space | Accessible agents or graph | Episodic, semantic, consolidation | 120 agents in the paper | Persona scores, tests against survey data | Python, MIT, active |
| [MineLand](https://arxiv.org/abs/2403.19267) | Minecraft server | Vision, sound, touch with attenuation and obstruction | Vector library, planners | 64 or more (sources disagree) | Ablations on senses and needs | Python, MIT, archived |

Wider field: OASIS† (social media, up to one million agents), MiroFish†, AgentTorch†, Mesa-LLM†, EDSL†, and commercial products such as Simile† and Artificial Societies†.

## Perception: what is missing

Compared with [our perception page](../perception.md) and with what others do:

| Gap | Why it matters | Roadmap |
|---|---|---|
| Silent actions are heard as speech | Breaks the premise of the layer | RM-007 |
| Attention does not skip model calls | The documented saving and "silence as an outcome" do not happen | RM-014 |
| Coherence metrics are filled in by the engine | The layer's benefit cannot be shown | RM-012 |
| No ablation | MineLand compared runs with and without limited senses; we have a comparison script but no valid metric | RM-011 |
| No wall or door geometry | Rooms work only through matching labels | RM-036 |
| No record of what was missed or misheard | Rumour distortion needs partial intelligibility and source memory | RM-031 |
| Text only | MineLand uses images | RM-052 |

The design is ahead. The implementation and the evidence are behind.

## Validation practice worth adopting

- **Repeated runs with intervals** and a control without the intervention. Concordia Island compares shocked and control groups.
- **Simple baselines.** A marginal sampler or a rule-based model should be beaten before any claim is made. One study of farmer simulations reports that a generator using only marginal statistics beat every LLM configuration ([arXiv:2609.15038](https://arxiv.org/abs/2609.15038)‡).
- **Prompt neutrality.** An audit of 576 studies found that models recognised the experiment in 65.2% of cases, and that 50.6% of prompts predetermined the outcome ([arXiv:2509.18052](https://arxiv.org/abs/2509.18052)‡). Our rumour scenario does the latter: the mayor's prompt already describes the rumour and calls it false.
- **Diversity checks.** Models tend towards an average persona, so compare the spread of behaviour and not only its mean ([arXiv:2506.19806](https://arxiv.org/abs/2506.19806)‡).
- **Human reference points.** The follow-up to Generative Agents reports 69.4% accuracy on survey answers from interviews, against 79.5% when the same people repeat the survey ([arXiv:2411.10109](https://arxiv.org/abs/2411.10109)).

## The proposed evolutions

An external review suggested five directions and one vertical.

| Proposal | Assessment | Roadmap |
|---|---|---|
| Belief system | Worth doing. Source credibility and traceable belief changes are an open area and fit the perception layer. Needs working message delivery and better memory first | RM-031 |
| Real economy | Needed for price or resource shocks. Start with conserved stocks and trades, not a macro model | RM-030, RM-032 |
| Evolving memory | Worth doing in small steps. Retrieval first, reflection after | RM-031 |
| Parallel universes | The strongest use of record and replay, and rare in TypeScript. Impossible until runs are reproducible and interventions exist | RM-010, RM-033 |
| Empirical validation | The proposal with the most value for credibility. Start with baselines and repeated runs, then real data | RM-011, RM-035 |
| Agri-food vertical | Active but not crowded. Good public data (FADN/FSDN, Eurostat, World Bank prices). A shock such as urea +70% and irrigation −30% needs coded farm economics, and agent-based farm models such as AgriPoliS are the bar | RM-050 |

## Corrections to the supplied research

- Emergence World: the first author is Akkil, not Kokku. The paper defines eleven indicators and the repository lists nine.
- Emergence World's prompts and data are for non-commercial use. Cite them, do not reuse them.
- MineLand's agent count differs between its abstract, README and paper body.
- AgentSociety 2's 10,000 agents is a statement of capability; its overhead test used 100.
- Concordia Island was posted on 10 December 2026 and is very recent.
