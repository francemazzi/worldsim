# Multi-World Federation

WorldSim worlds run in isolation by default: each [`WorldEngine`](../src/engine/WorldEngine.ts)
owns its `MessageBus`, `ConversationManager`, `BrainMemory`, and stores. The
federation layer adds opt-in cross-world communication and agent migration on
top of that, without changing the behaviour of single-world setups.

## Status

| Phase | Topic                                | Status |
|-------|--------------------------------------|--------|
| 0     | Type vocabulary, schemas, ADR        | Complete |
| 1     | Async cross-world messaging          | **Complete** (this branch) |
| 2     | Global agent directory & discovery   | Planned |
| 3     | Synchronous cross-world calls        | Planned |
| 4     | Agent travel & live migration        | Planned |
| 5     | Studio observability for federation  | Planned |

See the implementation plan at
`~/.claude/plans/devi-pianificare-la-possibilit-bubbly-engelbart.md` for the
detailed roadmap.

## Core concepts

### World as an isolation boundary

A *world* is a confine of state — memory, rules, agent registry, local tick
clock. It does not necessarily map to geography. The same federation primitives
fit three usage patterns:

| Scenario                     | Example                               | Tuning |
|------------------------------|---------------------------------------|--------|
| Multi-city / geographic      | Firenze ↔ Roma ↔ Milano               | High `estimatedTicks`, real GPS coordinates, Redis transport |
| Multi-department / single building | HR ↔ Tech ↔ Admin               | `estimatedTicks: 0`, in-memory transport, calls instead of travel |
| Multi-tenant / SaaS-style    | Customer A ↔ Customer B               | No travel, selective messaging, directory with permission filtering |

When agents only differ by *logical grouping* and share memory, rules, and tick
rate, prefer in-world grouping via
[`InMemoryGroupStore`](../src/stores/InMemorySocialStores.ts) over federation.

### Federated agent identifiers

A `FederatedAgentId` is a string of the form `worldId:agentId` (for example
`firenze:maria`). The colon is reserved as a separator; world ids must not
contain it. Helpers in [`FederatedAgentId.ts`](../src/federation/FederatedAgentId.ts)
provide `format`, `parse`, `isFederatedAgentId`, `isExternal`, and
`stripLocalPrefix`.

### Asynchronous by default

Worlds tick at independent rates. A cross-world message is a "letter": it
leaves world A at tick *N* and is delivered at the *next* tick of world B —
whatever that happens to be. This is realistic and dramatically simpler than
synchronising tick clocks.

A world receives letters from the end of its start-up. `InMemoryFederationTransport`
keeps nothing for a world that is still starting, so a letter sent before then does
not arrive. With a journal, `planFederationResume` finds it among those in transit.

The exception is Phase 3 *calls*, which temporarily lock both participants
into a turn-taking sub-loop coordinated by `FederatedConversationManager`.

### Transport-agnostic

`FederationTransport` is the single integration seam. Phase 1 ships:

- `InMemoryFederationTransport` — single-process tests and demos.
- `RedisFederationTransport` — multi-process production deployments.

Adding a new transport (NATS JetStream, Kafka, …) means implementing the
interface; nothing else changes.

### Opt-in

A `WorldEngine` constructed without a `federation` field on its config keeps
the exact behaviour it has today. Federation is configured by passing a
`FederationConfig` that names the local `WorldNode`, picks a transport, and
optionally provides a directory and a travel map.

## Trust between worlds

A world receives messages only from the worlds it lists. Without `peers` it can send, but accepts nothing:

```typescript
import { WorldEngine } from "worldsim";
import { RedisFederationTransport } from "worldsim/federation";

const world = new WorldEngine({
  worldId: "roma",
  llm,
  federation: {
    worldNode: { worldId: "roma", displayName: "Roma", capabilities: ["messaging"] },
    transport: new RedisFederationTransport({ redisUrl: "rediss://redis.internal:6380" }),
    peers: ["firenze", "milano"],
  },
});
```

An incoming envelope is dropped, and counted in one warning per tick, when:

- it is malformed, its payload exceeds 65,536 characters, or an id contains a colon;
- it does not come from a listed peer or is addressed to another world;
- it has already been received;
- the queue is full. The limit is `maxInboundQueue`, 1000 by default.

**The transport must be trusted.** `peers` checks the sender an envelope *declares*; envelopes are not signed. Whoever can publish on the transport can use the name of a listed peer. With Redis, use TLS (`rediss://`), credentials for each world, and access rules that keep everyone else out.

A message from a peer is only ever a message. Pausing, resuming and stopping agents happens through the engine and its control agents, on a channel that peers, agents and tools cannot reach.

## Going on after an interruption

Worlds that stopped, or crashed, at different ticks go on together. Each one needs a [journal](./guide/run-journal.md):

```ts no-check
import { planFederationResume } from "worldsim/federation";

const { replay, ticks, inTransit } = await planFederationResume(["runs/roma-1", "runs/firenze-1"]);

const roma = new WorldEngine({ ...romaSettings, journal: { directory: "runs" }, replay: replay["roma"] });
const firenze = new WorldEngine({ ...firenzeSettings, journal: { directory: "runs" }, replay: replay["firenze"] });
addTheSameAgentsAndPlugins(roma, firenze);
await Promise.all([roma.start(), firenze.start()]);
```

Each world goes on from its last complete tick, as [a single world does](./guide/run-journal.md#going-on-after-an-interruption). Messages that had been sent and not received (`inTransit`) arrive in the first new tick, once.

- Nobody has to stop at the same moment. Messages leave when their tick is over and written, so no world has received something that its sender does not remember.
- Worlds in different processes can each call `planFederationResume` on the same runs: the result is the same.
- The worlds wait for each other, 60 seconds unless `waitMs` says otherwise. A world with another plan, or with none, is refused before anything new happens.
- All the worlds that exchanged messages are needed. If one is missing, or if the runs did not go on together, the plan fails and says why.
- `replay` holds the texts of the messages in transit. Treat it like a journal.

The guarantees and their limits are in [ADR 019](./adr/019-resuming-connected-worlds.md).

## Type surface (Phase 0)

The full type vocabulary lives under [`src/federation/`](https://github.com/francemazzi/worldsim/tree/main/src/federation)
and is re-exported in two places:

- `import type { FederatedAgentId, ... } from "worldsim";` — convenience.
- `import { ... } from "worldsim/federation";` — dedicated sub-export.

Zod schemas in [`src/federation/schemas.ts`](../src/federation/schemas.ts)
cover every payload that crosses a process boundary so each adapter can
validate inbound data before trusting it.

## Architectural decisions

See [`docs/adr/001-federation-model.md`](./adr/001-federation-model.md) for the
rationale behind the asynchronous model, the `worldId:agentId` namespace, and
the opt-in posture.
