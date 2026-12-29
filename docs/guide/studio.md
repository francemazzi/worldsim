# Studio Dashboard

WorldSim includes a built-in web dashboard for real-time simulation monitoring:

```bash
npx worldsim studio
# Open http://localhost:4400
# Optional: --port 5000, --host 0.0.0.0, --no-open
```

- **Live agent state** — mood, energy, goals, status
- **Event timeline** — every action, every tick
- **Relationship graph** — force-directed visualization of social connections
- **Simulation report** — mood heatmaps, energy charts, action distribution, timeline
- **Multi-world operations** — monitor and compare multiple world runs (city/country shards)

## Main sections

- **Dashboard** — what is happening, and [who changed](#what-is-happening-and-who-changed) after which intervention
- **Agents** — inspect profile, current status, goals, mood and energy in real time
- **Event Log** — follow what happens at each tick, in sentences, with the newest first
- **Perception** — when `interaction.mode === "perception"`: live stimuli on the bus, open topics, ranked percepts and active needs per agent (see [Perception Layer](/perception))
- **Relationship Graph** — visualize who influences whom and how social ties evolve
- **Report** — review post-run metrics, trends, and behavior distribution

## What is happening, and who changed

The **Dashboard** starts with the state of the world and its latest events. Next to them, **Who changed** compares the mood and the energy of each agent now with those before an [intervention](./creating-scenarios.md#interventions-what-happens-to-the-world), or at the start when there was none. Choose another moment from the list.

- The comparison starts from the values that agents had when the intervention arrived, before they could react.
- What changed after an intervention need not have changed because of it. To tell the two apart, compare [branches](#trying-another-future) with and without it.
- Studio keeps the start and the last 20 ticks with an intervention, from when it is opened. It compares nothing for ticks that it has not seen.
- The first 200 agents are listed: another mood first, then the largest difference in energy. The totals count everyone except control agents.

Scripts read the same from `GET /api/changes`, with `since` for a moment other than the latest: `start`, or the tick of an intervention.

The name of an agent opens their details beside the page, and **Why?** opens [the reasons of an action](#why-did-they-act). **Close** or Escape goes back to where you were. In a window narrower than 1000 px they take the place of the page until you close them.

## With a keyboard or a phone

Everything can be reached with Tab and used with Enter. The first Tab on a page shows a link that skips the menu, and a page that you open takes the focus, so that the next Tab goes into it. Charts are pictures with a short description, and **Show values** under each one opens the same numbers as a table.

On a screen narrower than 720 px the menu is behind the **Menu** button. Wide charts and tables scroll sideways inside their box.

## Reading the charts

Each chart has a legend above it. Point at a cell, a bar or a line, or tap it, to read its value. **Show values** opens all of them as a table.

- **Moods** go from orange, unpleasant, to blue, pleasant, with the values that the report uses for the variance and the contagion of moods. A mood that it does not know is only outlined and counts as neutral there.
- **Energy** has a colour for each agent up to three. With more, choose up to three to follow: the others stay behind, in grey.
- **Relationships** between the same two agents share one line, and pointing at it says what each feels for the other. Point at an agent to see only its own. When names do not all fit, those of the weaker relationships are left out: the table has them all.

## Addresses

The address of the browser says what is on screen: the page, the world and the run, the section of the report, and the agent or the action that is open beside it. You can reload it, keep it as a bookmark, copy it to another tab or go back.

```text
http://localhost:4400/#page=agents&agent=ada&world=village&run=5f0c2a9e-...
```

- **A run stays the one you asked for**, also when a later run has the same world, such as a [branch](#trying-another-future). **Open** in **World Runs** shows any other.
- **Runs live as long as Studio does.** After a restart an old address opens the latest run instead, and Studio says so.
- **The token is never part of it**, so whoever gets the address needs their own way in. When you open Studio with `#token=...`, the page takes the token out at once.
- Addresses of agents and of reasons from before they opened beside the page still work.
- Filters of the event log, searches and the runs chosen for a comparison are not in the address.

## Pause, resume and stop

The buttons under the state of the world, at the bottom of the side bar, act on the run on screen and on no other, also when several runs share a world.

- **Pause** lets the current tick finish, and **Resume** goes on from there. With a real model a tick can take a while, and its calls are paid for.
- **Stop** asks for confirmation, because a run that was stopped cannot be resumed. What it left can still be read, and its report covers the ticks that were run.

Scripts use `POST /api/world/pause`, `/resume` and `/stop`, with a `runId` or a `worldId` in the address. The answer has the `status` that the engine reports, without waiting for the tick. A request that names no world gets a 400, and one about a run that is over a 409.

In code, [`start()` also resolves at a pause](./ticks.md#pause-resume-stop). A script that goes on with the report or closes a database after `await engine.start()` does so when someone presses **Pause**: check `engine.getStatus()` first, or put that work in the `onWorldStop` hook of a plugin. `worldsim demo` and `worldsim run` wait for the real end.

## Why did they act?

Each action in the **Event Log** and on the **Dashboard** has a button, **Why?**, that opens what is known about it beside the page: what the agent read, what did not reach it and for which reason, the rules and the verdict, what followed, and the cost of the turn. From what it read you can go back to the action of whoever said it.

It reads the [journal of the run](./run-journal.md#why-an-agent-did-something), so the run must have one: set `WorldConfig.journal`, or give the command line a folder. An action can be opened once its tick has ended.

```bash
npx worldsim studio --record ./runs
```

`--record` works with `demo` and `run` too, not with `demo --offline`. The folder then holds all that agents read and wrote: see [personal data](./run-journal.md#personal-data-and-credentials).

When Studio has a `token`, this view hides the text of private messages, of thoughts and of what tools were given and answered. `--diagnostics`, or `diagnostics: true` in the options, shows them. The setting is about this view only: the event log shows the payload of actions to whoever can open Studio.

## Trying another future

From **World Runs** you can go back to a tick of a run, change something, and compare what happens. Start Studio with a folder for the journals, and start the scenario from the page:

```bash
npx worldsim studio --record ./runs
```

1. **Branch**, next to a run, asks for the last tick in common and for what changes in the next one: something everyone is told, a message for some agents, new values for an entity, or nothing. With replicas you get several equal branches.
2. The branch [repeats the recorded ticks](./run-journal.md#trying-another-future) without calling the model, then goes on for real, with the provider and the key of the run it comes from. That part costs money.
3. **Compare** puts the selected runs side by side, tick by tick, and marks the first difference from the first one. It gives the same answer as [`compareRuns`](./run-journal.md#comparing-runs).
4. **Download** saves the comparison as JSON, with the version, the settings, the tokens, the cost and the errors of each run. Credentials are left out. The settings include the profiles of the agents.

A run that failed is shown with its reason and left out of the comparison, because it would cut the others to its length. A model can answer differently to the same question: branches with nothing changed, and more than one replica, tell how much of a difference is chance.

Studio can branch the scenarios that were started from its page since it was opened. For other runs, use [the library](./run-journal.md#trying-another-future). Rules cannot be changed from the page.

With a `token`, the comparison leaves out the text of the first difference unless `diagnostics` is on.

## Programmatic setup

```typescript
import { studioPlugin } from "worldsim";

engine.use(studioPlugin({ engine, port: 4400, memoryStore, graphStore }));
```

## Several worlds

Studio can hold several worlds, and keeps each run with its own stores after it ends. Requests to the API say which one they are about with `worldId` or `runId` in the address, for example `/api/agents?worldId=village`:

- `runId` is one run. `POST /api/scenario/start` returns it, and `/api/worlds` lists them all.
- `worldId` is the latest run of that world, a running one first.
- Without either, it is the running world that started first or, when none is running, the latest run.

An unknown id is a 404: Studio never answers with another world. The socket events carry the `worldId`. `request:snapshot` accepts a `worldId` or a `runId`, and `command:pause`, `command:resume` and `command:stop`, which act on one agent, accept a `worldId`.

## Large and fast worlds

Studio sends what a world logs in a tenth of a second as one `world:update` message. The page draws at most once per frame, and only the parts that changed. Long lists show 100 rows at a time, and older events are loaded when you ask for them. The charts of a report still draw every agent.

Events are numbered from 0 within a run. A page that comes back after losing the connection asks for the current state and carries on from there, and `/api/events?before=<seq>` reads the events before a given one. The engine keeps the last `eventLogMaxSize` events, so older ones cannot be loaded.

## Who can connect

By default Studio serves only the machine it runs on, and refuses requests from web pages of other sites. No configuration is needed for local use.

To open it from another machine, choose a host and a token of at least 16 characters. Without the token Studio does not start.

```bash
export WORLDSIM_STUDIO_TOKEN="$(openssl rand -hex 32)"
npx worldsim studio --host 0.0.0.0
```

In code:

```typescript
import { studioPlugin } from "worldsim";

engine.use(
  studioPlugin({
    engine,
    host: "0.0.0.0",
    token: process.env.WORLDSIM_STUDIO_TOKEN,
  }),
);
```

The page asks for the token and keeps it until the tab is closed. Scripts send it as `Authorization: Bearer <token>`.

- **Use HTTPS outside a trusted network.** The token and the data travel in clear text otherwise. Put Studio behind a reverse proxy that adds TLS. The proxy must keep the original `Host` header, or its public address must be listed in `corsOrigin`.
- **A token gives full control**: whoever has it can start runs, which cost money, pause, resume and stop them, and change or delete stored data.
- **Another web page** can use the API only if its origin is in `corsOrigin`, for example `"http://localhost:5173"`. `"*"` requires a token.

### Scenarios sent to Studio

A scenario uploaded in the page or sent to the API has fewer permissions than code you run yourself:

- it uses the provider configured on the host. To choose another address, model or header, the request must include its own `llm.apiKey`;
- its agents cannot set `llm` or `mcp`;
- its rule files must be `.json` or `.pdf` files inside the folder Studio was started from.

### Streaming server

`WorldSimServer` follows the same rules, with the same `host`, `token` and `corsOrigin` options. Clients pass the token when they connect:

```typescript no-check
const socket = io("https://simulation.example", { auth: { token } });
```

## UI Examples

Relationship Graph view (real-time social connection map):

![Relationship Graph](/relationships.png)

Agent Details view (profile, internal state, and memory timeline):

![Agent Details](/agent_details.png)
