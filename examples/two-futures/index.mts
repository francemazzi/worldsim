import { createWorld } from "worldsim";

const world = await createWorld({ scenario: "agricultural-community", population: 10, seed: 42 });
await world.run(3);

const alternative = world.fork();
alternative.inject({ type: "price-shock", resource: "fertilizer", multiplier: 1.8 });
await Promise.all([world.run(3), alternative.run(3)]);

const comparison = await world.compare(alternative);
console.log("They part at tick", comparison.runs[1]?.divergence?.tick);
console.log("Actions", comparison.metrics["actions"]?.last, "tokens", comparison.metrics["tokens"]?.last);
await Promise.all([world.close(), alternative.close()]);
