/**
 * Runs a short simulation against the built package, with no API key and no outbound network.
 *
 * The model is a local OpenAI-compatible server, so the real adapter is exercised too.
 * Run `npm run build` first.
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { InMemoryGraphStore, InMemoryMemoryStore, WorldEngine, type WorldConfig } from "worldsim";
import { blockOutboundNetwork } from "./lib/networkGuard.mjs";

const TICKS = 3;
const PEOPLE = ["ada", "bruno", "carla"];

for (const name of Object.keys(process.env)) {
  if (/_API_KEY$/.test(name)) delete process.env[name];
}

const guard = blockOutboundNetwork();
let modelCalls = 0;

const model = createServer((request, response) => {
  let body = "";
  request.setEncoding("utf8").on("data", (part: string) => { body += part; }).on("end", () => {
    modelCalls++;
    // Without a verdict of the control agent for each action, nobody would act.
    const { messages } = JSON.parse(body) as { messages: Array<{ content: string }> };
    const actions = (messages.at(-1)?.content ?? "").split("\n").filter((line) => line.startsWith('{"actionId"'));
    const reply = actions.length
      ? actions.map((line) => ({ actionId: (JSON.parse(line) as { actionId: string }).actionId, verdict: "allowed" }))
      : { actionType: "speak", content: `Hello ${modelCalls}`, stateUpdate: { energy: 80 } };
    response.setHeader("content-type", "application/json");
    response.end(
      JSON.stringify({
        id: `mock-${modelCalls}`,
        object: "chat.completion",
        created: 0,
        model: "mock",
        choices: [
          { index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(reply) } },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }),
    );
  });
});
await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
const { port } = model.address() as AddressInfo;

async function simulate(mode: "legacy" | "perception"): Promise<void> {
  const config: WorldConfig = {
    worldId: `smoke-${mode}`,
    maxTicks: TICKS,
    tickIntervalMs: 0,
    llm: { baseURL: `http://127.0.0.1:${port}/v1`, apiKey: "not-a-key", model: "mock", maxRetries: 0 },
    rulesPath: {
      json: [fileURLToPath(new URL("../examples/community-demo/rules/community-rules.json", import.meta.url))],
    },
    memoryStore: new InMemoryMemoryStore(),
    graphStore: new InMemoryGraphStore(),
    interaction: { mode, defaultSenses: [{ channel: "sound", radiusKm: 1 }] },
  };
  const world = new WorldEngine(config);
  const ticks: number[] = [];
  const speakers = new Set<string>();
  world.on("tick", (tick) => ticks.push(tick));
  world.use({
    name: "smoke-recorder",
    version: "1.0.0",
    async onAgentAction(action) {
      if (action.actionType === "speak") speakers.add(action.agentId);
      return action;
    },
  });

  world.addAgent({ id: "governance", role: "control", name: "Governance" });
  for (const id of PEOPLE) {
    world.addAgent({ id, role: "person", name: id, iterationsPerTick: 1, systemPrompt: `You are ${id}.` });
    world.updateAgentPosition(id, 45.0, 9.0);
  }

  const callsBefore = modelCalls;
  await world.start();

  assert.equal(world.getStatus(), "stopped");
  assert.equal(ticks.length, TICKS, `${mode}: expected ${TICKS} ticks`);
  assert.deepEqual([...speakers].sort(), PEOPLE, `${mode}: every person must speak`);
  console.log(`${mode}: ${ticks.length} ticks, ${modelCalls - callsBefore} model calls`);
}

try {
  await simulate("legacy");
  await simulate("perception");
} finally {
  guard.restore();
  model.closeAllConnections();
  model.close();
}

assert.deepEqual(guard.blocked, [], "the simulation tried to reach the network");
console.log("No outbound connection attempted.");
