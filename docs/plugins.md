# Plugin Authoring Guide

Plugins are the primary extension mechanism in `worldsim`. They can observe and transform agent actions, inject tools that agents can call, react to lifecycle events, and integrate with external systems.

---

## WorldSimPlugin interface

A plugin is any object that satisfies the `WorldSimPlugin` interface (defined in [`../src/types/PluginTypes.ts`](../src/types/PluginTypes.ts)):

```ts no-check
interface WorldSimPlugin {
  name: string;
  version: string;
  parallel?: boolean;

  onBootstrap?(ctx: WorldContext, rules: RulesContext): Promise<void>;
  onWorldTick?(tick: number, ctx: WorldContext): Promise<void>;
  onAgentAction?(action: AgentAction, state: AgentState): Promise<AgentAction>;
  onActionProposed?(action: AgentAction, state: AgentState): Promise<AgentAction>;
  validate?(action: AgentAction, ctx: WorldContext): Promise<CheckObjection | undefined>;
  afterCommit?(action: AgentAction, ctx: WorldContext): Promise<void>;
  onRejected?(action: AgentAction, rejection: ActionRejection, ctx: WorldContext): Promise<void>;
  onAgentActionsBatch?(actions: AgentAction[], ctx: WorldContext): Promise<void>;
  afterTick?(tick: number, ctx: WorldContext): Promise<void>;
  onRulesLoaded?(rules: RulesContext): Promise<void>;
  onWorldStop?(ctx: WorldContext, events: WorldEvent[]): Promise<void>;
  onAgentStatusChange?(
    event: AgentControlEvent,
    oldStatus: AgentStatus,
    newStatus: AgentStatus,
  ): Promise<void>;
  onTurnInput?(agentId: string, input: TurnInput, ctx: WorldContext): Promise<void>;
  onMessageRouted?(
    receipt: MessageDeliveryReceipt,
    ctx: WorldContext,
  ): Promise<void>;

  tools?: AgentTool[];
}
```

All hooks are optional. Implement only the ones you need.

### Hook reference

| Hook | Called when | Can transform? |
|------|-----------|----------------|
| `onBootstrap` | After rules are loaded and before agents start. Use for initialization. | No |
| `onWorldTick` | At the start of every tick, before agents execute. | No |
| `onAgentAction` | Once per action, before it is recorded. In `enforce` mode only for allowed actions. Return the (optionally modified) action. | Yes |
| `onActionProposed` | Only in `enforce` mode, in place of `onAgentAction` for that plugin: before the action is judged. If it throws, the action is rejected. | Yes |
| `validate` | Only in `enforce` mode, after `onActionProposed` and before a control agent is asked, and again before the action takes effect when others have acted in the meantime. Return an objection, or nothing. If it throws, the action is rejected. | No |
| `afterCommit` | Once for each action that took effect. React here: change resources or needs, count, send. | No |
| `onRejected` | Only in `enforce` mode, once for each rejected action, with the verdict and the reason. | No |
| `onAgentActionsBatch` | Once per tick with all actions. Mutually exclusive with `onAgentAction` for the same plugin. | No |
| `afterTick` | Once per tick, when actions, needs, relationships and control decisions have all taken effect. Use it to measure the world. | No |
| `onRulesLoaded` | After all rule files are parsed. Use to inspect or augment rules. | No |
| `onWorldStop` | When the engine stops. Receives the full event log. | No |
| `onAgentStatusChange` | On any agent lifecycle transition (start, pause, resume, stop). | No |
| `onMessageRouted` | After speech is delivered or deliberately dropped. Receives the final route and audience. | No |
| `onTurnInput` | Before an agent decides, with exactly the messages and percepts it is about to be told. | No |

### Registering a plugin

```ts
engine.use(myPlugin);
```

Plugin names must be unique. Attempting to register a duplicate name throws an error.

---

## The parallel flag

By default, plugin hooks run sequentially in registration order. Set `parallel: true` to allow a plugin's hooks to run concurrently with other parallel plugins.

```ts
const myPlugin: WorldSimPlugin = {
  name: "async-logger",
  version: "1.0.0",
  parallel: true, // Hooks run concurrently with other parallel plugins
  async onWorldTick(tick) {
    await sendToExternalService(tick);
  },
};
```

Execution order:
1. All `parallel: true` plugins for a given hook run concurrently via `Promise.all`.
2. All sequential plugins (default) run in registration order, after parallel ones complete.

Errors in any plugin hook are caught; they never crash the engine. Each one is logged as a warning and as a `plugin:error` event with the plugin, the hook, the duration and the message. `engine.getPluginStats()` returns the calls, the errors and the total time of each plugin.

Plugins that run in parallel must not affect each other: each one gets its own copy of the actions in `onAgentActionsBatch`.

Source: [`../src/plugins/PluginRegistry.ts`](../src/plugins/PluginRegistry.ts)

---

## Chance and time

A plugin or a tool that throws dice with `Math.random()` gives another result each time the same run is repeated. Use the draws and the dates of the world:

```ts
import { worldNow, worldRandom } from "worldsim";

const harvest = worldRandom() < 0.3 ? "poor" : "good"; // drawn from WorldConfig.seed, tick and agent
const noted = worldNow(); // when the tick started, plus a millisecond for each date given to the same agent
```

Outside a running world they are `Math.random()` and the current date. To measure how much results vary, give each run its own `seed`: with the same one the dice fall in the same way.

---

## The phases of an action

| Phase | `enforce` mode (default with a control agent) | `observe` mode |
|---|---|---|
| Change the proposal | `onActionProposed` | Not called |
| Object to it | `validate` | Not called |
| The action takes effect | Only if allowed. `onAgentAction` can still change it first | Always, before any plugin sees it |
| React | `afterCommit`, or `onRejected` | `afterCommit`, for every action |

A plugin that reacts to actions belongs in `afterCommit`. In `enforce` mode a blocked `drink` never gets there, so it cannot quench a thirst:

```ts
import type { WorldSimPlugin } from "worldsim";

export function waterTank(litres: number): WorldSimPlugin {
  const isDrink = (payload: unknown) => (payload as { verb?: string } | null)?.verb === "drink";
  return {
    name: "water-tank",
    version: "1.0.0",
    async validate({ payload }) {
      return isDrink(payload) && litres < 1 ? { verdict: "blocked", reason: "the tank is empty" } : undefined;
    },
    async afterCommit({ payload }) {
      if (isDrink(payload)) litres -= 1;
    },
  };
}
```

`validate`, `afterCommit` and `onRejected` get a deep copy that cannot be changed. Trying to change it throws, and the error names the plugin. Objects of a class inside the payload, such as dates, are not copied.

Two agents can want the same thing in the same tick. `validate` is asked again when the turn to act comes, so only one of two `drink` actions gets the last litre. It must change nothing, because it can run more than once.

The tools that an agent calls in one turn are proposed, and rejected, one at a time. Those that ran are committed together, as one `tool_call` action with all the results.

In `observe` mode the verdict comes after the action has taken effect, so a blocked action still reaches `afterCommit`. Use `enforce` when a rejection has to count.

### Moving from `onAgentAction`

A plugin with `onAgentAction` keeps working. Move it when it does not change the action:

| Your hook | Move it to |
|---|---|
| Counts, sends or stores actions, or changes a resource | `afterCommit`, without the `return` |
| Refuses some actions | `validate` |
| Changes the action before anyone judges it | `onActionProposed` |
| Changes the record of the action in every mode | Leave it in `onAgentAction` |

---

## Batch hooks vs per-action hooks

For plugins that process actions, you have two choices:

### `onAgentAction` (per-action)

Called once per action. Receives the action and the agent's current state. Must return the action (optionally transformed). Use this when you need to modify or filter individual actions.

```ts
async onAgentAction(action, state) {
  if (action.actionType === "speak" && typeof action.payload === "string") {
    // Censor profanity
    action.payload = censor(action.payload);
  }
  return action;
}
```

### `onAgentActionsBatch` (batch)

Called once per tick with all actions from that tick. More efficient for plugins that process multiple actions at once (logging, analytics, bulk writes). When a plugin implements `onAgentActionsBatch`, its `onAgentAction` is **not** called.

```ts
async onAgentActionsBatch(actions, ctx) {
  await db.insertMany(actions.map(a => ({
    tick: a.tick,
    agent: a.agentId,
    type: a.actionType,
  })));
}
```

---

## Observing message delivery

`onAgentAction` observes what an agent attempted to do. `onMessageRouted`
observes the final delivery outcome after conversation, neighborhood,
proximity, perception, and fallback routing have been resolved.

```ts
import type {
  MessageDeliveryReceipt,
  WorldSimPlugin,
} from "worldsim";

export function createDeliveryStore(
  save: (receipt: MessageDeliveryReceipt) => Promise<void>,
): WorldSimPlugin {
  return {
    name: "delivery-store",
    version: "1.0.0",
    parallel: true,
    async onMessageRouted(receipt) {
      await save(receipt);
    },
  };
}
```

A receipt contains:

- `messageId`, `from`, and `tick`
- `route`: `conversation`, `neighborhood`, `proximity`, `perception`,
  `broadcast`, or `dropped`
- `recipients`: the exact agent IDs for directed/group delivery, `"*"` for
  broadcasts, or an empty array for dropped messages
- the final routing metadata (`conversationId`, `threadId`, `audienceKey`,
  perception IDs, and opaque integrator metadata)
- `reason` when routing drops a message

Delivery hooks are observational. Their return values are ignored, and an
observer error is logged without rolling back or duplicating delivery.

### Correlation metadata

Use `AgentAction.metadata.custom` for application-specific correlation:

```ts
const action: AgentAction = {
  agentId: "agent-1",
  actionType: "speak",
  payload: { text: "Can we meet next week?" },
  tick: 12,
  metadata: {
    custom: {
      workflowId: "workflow-42",
      outcomeId: "availability-confirmed",
    },
  },
};
```

WorldSim preserves `custom` but does not interpret it. Do not place secrets,
credentials, or unnecessary personal data in message metadata: delivery
observers and persistence plugins can receive it.

---

## Registering tools for agents

Plugins can expose tools that agents can invoke during their agentic loop. Add them to the `tools` array on the plugin.

### AgentTool interface

```ts
interface AgentTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>; // JSON Schema
  effect?: "read" | "simulated-write" | "external";
  readOnly?: boolean;
  timeoutMs?: number;
  validate?(input: unknown, ctx: WorldContext): Promise<string | undefined>;
  execute(input: unknown, ctx: WorldContext): Promise<unknown>;
}
```

- `name` — unique tool name (across all plugins).
- `description` — shown to the LLM so agents understand when to use the tool.
- `inputSchema` — JSON Schema object describing the expected input shape.
- `execute` — runs when an agent calls the tool. Receives the parsed input and the current `WorldContext`.
- `effect` — what the tool does. See [Tools that reach outside](#tools-that-reach-outside).
- `readOnly` — the tool changes nothing, in the world or outside it. In `enforce` mode it runs without asking a control agent. `effect: "read"` implies it. Set it on an `external` tool that only fetches data. Leave it out when in doubt.
- `timeoutMs` — for an `external` tool, how long to wait before the outcome counts as uncertain. Default: no limit.
- `validate` — returns why the call cannot work, for instance an unknown recipient. Used in `enforce` mode before a control agent is asked. It must not change anything.

In `enforce` mode `onAgentAction` runs only for actions that were allowed, before others can notice them.

### Tools that reach outside

| `effect` | The tool | In `enforce` mode | Repeated call |
|---|---|---|---|
| `read` | Only looks at the simulated world | Runs without approval | Runs again |
| `simulated-write` | Changes the simulated world | Waits for the decision | Runs again |
| `external` | Reaches a service, a person or a file | Waits for the decision, unless `readOnly` | Returns the recorded result |

The engine warns at the start about tools that declare nothing, and does not record their calls. `tools.undeclared: "reject"` refuses to start instead. For a tool you cannot change use `declareToolEffect(tool, "external")`. MCP tools are always `external`.

External calls go through a ledger. The record is saved before the call and again when the outcome is known. A call is the same when world, agent, tick, tool and input are the same:

```ts
import { FileToolLedger, WorldEngine } from "worldsim";

const engine = new WorldEngine({
  // The ledger recognises the calls of an earlier run by the id of the world.
  worldId: "village-2027-01",
  llm: { baseURL: "...", apiKey: "...", model: "gpt-4o" },
  tools: { ledger: new FileToolLedger("./runs/village-2027-01.jsonl") },
});
```

- **The same call again**, also in a later run, returns the recorded result. Nothing is sent. For a new experiment use a new `worldId` or a new file.
- **A call that fails or times out** may have taken effect. It is recorded as uncertain, the agent is told, and the same call is not made again. A `readOnly` tool can be retried.
- **After a crash** during a call its outcome is unknown, so it is not made again.
- **`tools.external: "replay"`** makes no external call and connects to no MCP server. It answers from the ledger, and a call that is not there fails. Model calls are still made: a model that asks for something else gets an error from the tool.
- The tool finds the key in `ctx.metadata.idempotencyKey`. Send it to a service that supports idempotency keys: it also covers what the ledger cannot know.

Without `tools.ledger` the records stay in memory for that run. `FileToolLedger` stores the results as they are, which can include personal data, and one process at a time may use the file. For another storage implement `ToolLedger`.

The event log has `tool:repeated`, `tool:uncertain`, `tool:not_retried` and `tool:not_recorded`.

### How agents get tools

By default, every person agent receives all tools from all registered plugins. To restrict which tools an agent can access, set `toolNames` in the agent config:

```ts
engine.addAgent({
  id: "farmer",
  role: "person",
  name: "Farmer",
  toolNames: ["plant_seed", "harvest_crop", "walk_to"],
  // ...
});
```

Control agents do not receive plugin tools. They have their own built-in `control_agent` tool for governance.

---

## Built-in plugins

### ConsoleLoggerPlugin

A simple logger that prints tick progress, agent actions, status changes, and a summary on stop.

```ts
import { ConsoleLoggerPlugin } from "worldsim";

engine.use(ConsoleLoggerPlugin);
```

Source: [`../src/plugins/built-in/ConsoleLoggerPlugin.ts`](../src/plugins/built-in/ConsoleLoggerPlugin.ts)

### LifeSkillsPlugin

Provides a comprehensive set of simulation tools across multiple skill categories: movement (`walk_to`, `run_to`), social (`greet`, `chat_with`), physical, farming, technology, spiritual, academic, cooking, and crafting. Each tool returns narrative-flavored results with randomized outcomes.

```ts
import { LifeSkillsPlugin } from "worldsim";

engine.use(new LifeSkillsPlugin());
```

The skill categories and their tools are defined using a resolver pattern. See [`../src/plugins/built-in/LifeSkillsPlugin.ts`](../src/plugins/built-in/LifeSkillsPlugin.ts) for the full list.

### ReportGeneratorPlugin

Collects simulation data during the run and produces a `SimulationReport` when the world stops. Tracks actions, mood and energy, status changes, and a timeline of key events.

```ts
import { reportGeneratorPlugin } from "worldsim";

const report = reportGeneratorPlugin({ engine });
engine.use(report.plugin);

await engine.start();
const data = report.getReport(); // SimulationReport | null
```

What the numbers count:

| Metric | What it counts |
|--------|----------------|
| `metrics.actions.proposed` | Every action of an agent: the sum of the next three |
| `metrics.actions.rejected` | Refused before they took effect. Only in `enforce` mode |
| `metrics.actions.applied` | Took effect. In `observe` mode also the ones a control agent then blocked |
| `metrics.actions.failed` | Tool calls that were allowed and whose tools all gave an error |
| `metrics.ruleViolations` | Events `action:blocked`, `action:warned` and `rule:violation` |
| `metrics.byTick` | The same counts, and the stimuli, for each tick |
| `summary.totalActions`, `rawActions`, the actions of each agent | Applied and failed actions, not the rejected ones |
| `moodTrajectory`, `energyTrajectory`, `averageMoodByTick`, `averageEnergyByTick` | The state at the end of each tick. Tick 0 is the start |
| `shock.pre`, `shock.post` | Averages of up to `shockWindowTicks` ticks before the trigger, and from the trigger on. With a trigger at tick 1 `pre` and `deltas` are `null` |

The tools that ran in one turn count as one action. An answer the engine cannot read is not an action: it is in the event log as `action:invalid`. The metrics of messages and replies are in [Perception](./perception.md#reports--narrative).

The totals are added up tick by tick. They do not depend on `eventLogMaxSize` or `stimulusRetentionTicks`.

**Long runs.** The single actions take most of the memory. Write them to a file instead, and read them back when you need them:

```ts
import { FileActionLog } from "worldsim";

const actionLog = new FileActionLog("runs/42/actions.jsonl");
const longRun = reportGeneratorPlugin({ engine, actionLog });
engine.use(longRun.plugin);
// After the run:
for await (const action of actionLog.read()) console.log(action.tick, action.actionType);
```

The metrics do not change. `rawActions` is empty, so the narrative has no quotes and Studio no list of tools. Each run needs its own file, which holds the actions as the agents took them: it can contain personal data. Any object with `append()` and `read()` can take the place of the file.

Relationships are kept as differences from one snapshot to the next. `getGraphAt(tick)` rebuilds the last snapshot taken up to that tick. The time and memory of a long run are in [Scaling](./scaling.md#the-report-of-a-long-run).

This is a factory function (not a plain object) because it needs a reference to the engine. The plugin is marked `parallel: true` so it does not slow down the tick loop.

Source: [`../src/plugins/built-in/ReportGeneratorPlugin.ts`](../src/plugins/built-in/ReportGeneratorPlugin.ts)

### FiniteResourcesPlugin

Things that run out. An affordance with `consumes` takes that many units from the `quantity` of its entity:

```ts
import { FiniteResourcesPlugin } from "worldsim";

const resources = new FiniteResourcesPlugin();
engine.use(resources);
engine.addEntity({
  id: "well", kind: "object", name: "Well", position: { latitude: 45.07, longitude: 7.68 },
  state: { quantity: 40, clean: true },
  affordances: [{ verb: "drink", consumes: 1, requires: { target: ["clean"] } }],
});

resources.add("well", 5); // It rained.
console.log(resources.balances()); // initial, added, taken, quantity, unexplained
```

Agents use entities with one tool, `use_entity`. It fails, takes nothing and tells the agent why when:

- the quantity is not enough;
- a label of `requires.target` is not true in the state of the entity;
- the affordance has a label in `requires.actor` and your `actorMeets(agentId, label)` does not confirm it;
- the agent is more than `reachKm` away (0.05 by default). This is not checked when one of the two positions is unknown;
- your own `check` gives a reason.

The check and the write happen together, so two agents cannot take the last unit. In `enforce` mode a rejected use takes nothing. In `observe` mode a control agent judges after the fact, and the unit is gone.

Describing an act takes nothing. It also satisfies no need that a limited entity covers: with a limited `drink` in the world, "I drink from the well" no longer lowers thirst, and `use_entity` does. Your own rules in `NeedsSatisfierPlugin` still apply. Several uses in one turn count as one action, which satisfies each need once.

Change a quantity with `add()` or with `entityState` in an intervention. Anything else shows up as `unexplained` in the balance, and as a warning when the world stops.

A world with a `consumes` and without the plugin does not start. A scenario file adds the plugin by itself. An agent with a `toolNames` list needs `use_entity` in it.

Source: [`../src/plugins/built-in/FiniteResourcesPlugin.ts`](../src/plugins/built-in/FiniteResourcesPlugin.ts)

### EconomyPlugin

Money, stocks, prices and trades. The model decides what to buy and why; the plugin does the sums:

```ts
import { EconomyPlugin, FiniteResourcesPlugin } from "worldsim";

const resources = new FiniteResourcesPlugin();
const economy = new EconomyPlugin({
  market: "market",
  resources,
  holders: {
    maria: { money: 100 },
    shop: { goods: { fertiliser: 20 }, forSale: { fertiliser: 20 } },
  },
  recipes: [
    { id: "grow_wheat", by: ["maria"], inputs: { fertiliser: 1 }, takes: { well: 2 }, outputs: { wheat: 10 } },
  ],
});
engine.use(resources).use(economy);
engine.addEntity({ id: "well", kind: "object", state: { quantity: 40 } });
engine.addEntity({ id: "market", kind: "object", state: { prices: { fertiliser: 10, wheat: 2 } } });

// From tick 10 fertiliser costs 18, and wheat still costs 2.
engine.intervene({ id: "shortage", atTick: 10, entityState: { market: { priceMultipliers: { fertiliser: 1.8 } } } });
```

| Tool | What it does |
|---|---|
| `view_market` | Prices, what others offer, and what the agent can produce |
| `view_account` | The agent's own money and goods. Those of others only when `mayKnow(agentId, holder)` allows it |
| `buy_goods` | Buys from a holder what it offers, at the market price |
| `offer_goods` | Puts the agent's own goods on sale, or withdraws them with 0 |
| `pay_money` | Gives money, such as wages |
| `consume_goods` | Uses up goods |
| `produce_goods` | Follows a recipe. Present only when there are recipes |

- A trade happens completely or not at all. When money or goods are not enough the agent is told why and nothing changes. The check and the write happen together, so two agents cannot buy the same item.
- The agent that acts comes from the engine. A model cannot spend the money of another agent.
- Money and goods change hands. They are created only by the initial holdings, by recipes and by `economy.issue()`, and used up only by recipes and by `consume_goods`. `economy.totals()` shows each part, and the books are checked at the end of every tick.
- Money has cents and goods have thousandths. A cost is rounded up to the next cent.
- `account(holder)` and `onTransaction` are for your own reports. Agents left out of `holders` start with nothing.
- Saying "I buy a bag" costs nothing and moves nothing.
- An intervention replaces the whole `prices` or `priceMultipliers`, so write in it every good that keeps a multiplier. A good with a value that is not a number stops being sold.

Prices come from the scenario, not from demand: agents do not set them, and an expensive input does not raise the price of what it produces by itself. An agent with a `toolNames` list needs these tools in it.

Source: [`../src/plugins/built-in/EconomyPlugin.ts`](../src/plugins/built-in/EconomyPlugin.ts)

---

### BeliefsPlugin

What agents believe, apart from what is true and from what they were told:

```ts
import { BeliefsPlugin } from "worldsim";

const beliefs = new BeliefsPlugin();
engine.use(beliefs);

// The truth, to compare beliefs with. No agent is told.
beliefs.setFact("bridge", "it stays open");

await engine.start();

for (const belief of beliefs.beliefsOf("carla")) {
  console.log(belief.claim, belief.confidence, beliefs.isTrue(belief));
  console.log(beliefs.historyOf(belief.id)); // how the confidence changed, and why
  console.log(beliefs.trace(belief.id)); // back to who first said it
}
```

| Tool | What it does |
|---|---|
| `recall_heard` | The last 20 things the agent was told or noticed, with their IDs and who said them |
| `view_beliefs` | The agent's own beliefs |
| `form_belief` | Records a claim about a subject, the evidence for it and the beliefs it contradicts |

- **Evidence** is what the agent had in front of it at one of its turns: messages, speech it understood, things it perceived. A belief that cites anything else is refused.
- **The model** chooses the claim, the evidence and what it contradicts. **The code** computes the confidence, so an agent cannot declare itself certain.
- A false claim can be believed. It does not change the fact. `isTrue` compares the words of the claim with the fact, so "closed" and "it is closed" are different: compare them yourself when agents choose their own words.
- An agent believes something only when its model calls `form_belief`. With a model that rarely uses tools there will be few beliefs.
- The strongest belief about each subject is written in the `beliefs` of the agent's state, which its prompt shows. `showInPrompt: false` avoids it.

#### How confidence is computed

These numbers are modelling assumptions, not measures. They are exported as `EVIDENCE_WEIGHTS`.

| Evidence | Weight |
|---|---|
| Told by somebody | 0.3, up to 0.9 with full trust |
| Perceived by the agent itself | 0.9 |
| Already in the state at the start | 0.5 |

1. Trust is the strength of the `trusts` relationship in the `graphStore`, when the agent uses the evidence. Without a `graphStore` it is 0. A later change of trust does not touch beliefs already formed.
2. Each source leaves less doubt: `support = 1 − (1 − w₁)(1 − w₂)…`. Somebody who repeats the same thing counts once, with the greatest weight. Two people told by the same person count as two.
3. What contradicts a belief lowers it: `confidence = support × (1 − against) / (1 − support × against)`, where `against` is the support of the opposite side. Two claims with a support of 0.3 fall to 0.23 each. Both stay, linked by `contradictedBy`.

For another rule of weights pass `weigh`:

```ts
import { BeliefsPlugin, EVIDENCE_WEIGHTS } from "worldsim";

// These agents believe only their own eyes.
new BeliefsPlugin({ weigh: ({ kind }) => (kind === "told" ? 0.05 : EVIDENCE_WEIGHTS[kind]) });
```

When a claim proves true or false, [`recordRelationshipEvidence`](/architecture#what-agents-think-of-each-other) changes the trust in who said it.

#### Moving from the untyped `beliefs`

At the first tick, each entry of `initialState.beliefs` becomes a belief with evidence of kind `initial` and no speaker. The map itself stays as it was until the agent forms a belief about that subject. For beliefs loaded from elsewhere call `importBeliefs(agentId, map)`. Without the plugin the map works as before.

`trace` follows each speaker through the belief it had about the same `subject` when it spoke. It stops where a speaker had recorded none, and at the first evidence of each belief. An agent keeps the last 200 pieces of evidence that no belief uses (`maxEvidence`).

Source: [`../src/plugins/built-in/BeliefsPlugin.ts`](../src/plugins/built-in/BeliefsPlugin.ts)

---

## Example: creating a custom plugin

Here is a complete example of a plugin that logs actions to a database and provides a custom tool:

```ts
import type { WorldSimPlugin } from "worldsim";

export function createWeatherPlugin(db: Database): WorldSimPlugin {
  return {
    name: "weather",
    version: "1.0.0",
    parallel: true,

    // Initialize weather data on bootstrap
    async onBootstrap(ctx, rules) {
      await db.query("CREATE TABLE IF NOT EXISTS weather (...)");
    },

    // Update weather each tick
    async onWorldTick(tick, ctx) {
      const weather = generateWeather(tick);
      ctx.metadata.currentWeather = weather;
    },

    // Log all actions in bulk
    async onAgentActionsBatch(actions, ctx) {
      await db.insertMany(
        "action_log",
        actions.map((a) => ({
          tick: a.tick,
          agentId: a.agentId,
          type: a.actionType,
          weather: ctx.metadata.currentWeather,
        })),
      );
    },

    // React to agent lifecycle changes
    async onAgentStatusChange(event, oldStatus, newStatus) {
      console.log(`Agent ${event.agentId}: ${oldStatus} -> ${newStatus}`);
    },

    // Provide a tool that agents can call
    tools: [
      {
        name: "check_weather",
        description: "Check the current weather conditions in the world.",
        inputSchema: {
          type: "object",
          properties: {
            location: {
              type: "string",
              description: "The location to check weather for",
            },
          },
          required: ["location"],
        },
        async execute(input, ctx) {
          const { location } = input as { location: string };
          return {
            location,
            conditions: ctx.metadata.currentWeather ?? "sunny",
            temperature: 20 + Math.random() * 15,
          };
        },
      },
    ],
  };
}
```

A plugin for worlds in more than one language can have `toolsIn(locale)` next to `tools`. The engine then takes the tools from there, once for each agent, with the [`locale`](/guide/creating-scenarios#the-language-of-the-prompts) of the world. Keep the same tool names in every language: `toolNames`, tool policies and the journal use them.

Usage:

```ts
engine.use(createWeatherPlugin(myDb));
```

---

## Plugin design tips

- **Use `parallel: true`** for plugins that do I/O (database writes, HTTP calls, logging) and do not need to transform actions. This prevents slow plugins from blocking the tick loop.
- **Prefer `onAgentActionsBatch`** over `onAgentAction` when you only need to observe actions without transforming them. A single batch call is more efficient than N individual calls.
- **Keep `onWorldTick` lightweight** — it runs on every tick. Defer heavy work to background tasks or batch it in `onWorldStop`.
- **Tool names must be globally unique** across all plugins. If two plugins register a tool with the same name, the second one shadows the first.
- **Plugin hooks never crash the engine** — exceptions are caught and logged as warnings. Design your plugins to handle their own errors gracefully.
