import { createVillage } from "./village.js";

/** For a process of its own. The argument has the settings and the options of the village, as JSON. */
async function main(): Promise<void> {
  console.warn = () => undefined;
  const [config, options] = JSON.parse(process.argv[2]!) as Parameters<typeof createVillage>;
  const { engine, outside } = createVillage(config, options);
  await engine.start();
  console.log(JSON.stringify(outside));
}

void main();
