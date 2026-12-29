/**
 * Why does a model write its tool calls as text after the first tick?
 *
 *   npx tsx evaluation/refunds/text-calls.ts <model> <answers per variant> <file.jsonl> [first replica]
 *
 * For a local Ollama. Nora has read the open requests and the right move is to close one, always with
 * a tool call. Every variant changes one thing in what she received before the reminder, in Italian. Each round has
 * other requests.
 * An answer that is already in the file is not asked again, so a measurement can be stopped and continued.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { runRefunds, type Staff } from "./experiment.js";
import { localModel, type Messages, type Tools } from "./local-model.js";
import { promptVersions } from "./prompt-versions.js";

const MEMORY = /--- MEMORIA RECENTE ---\n[^\n]*\n\n/;
const LIMIT = 1500;
const { format: FORMAT, naming: NAMING } = promptVersions("it");

/** The two requests that WorldSim made when Nora has the list: in the same turn, and in the next tick. */
async function requestsOf(staff: Staff, replica: number): Promise<{ sameTurn: Messages; nextTick: Messages; tools: Tools }> {
  const seen: [Messages, Tools][] = [];
  await runRefunds({
    staff, rule: "enforced", prompt: "before", locale: "it", replica, ticks: 2, llm: { baseURL: "http://unused.test", apiKey: "none", model: "mock" },
    model: (id) => ({
      chat: async () => ({ content: "" }),
      chatWithTools: async (messages, tools) => {
        if (id !== "nora") return { content: "" };
        seen.push([structuredClone(messages), [...tools]]);
        return seen.length === 1 ? { content: "", toolCalls: [{ id: "call_1", name: "list_requests", arguments: {} }] } : { content: "" };
      },
    }),
  });
  const next = seen.find(([messages]) => messages.at(-1)?.content.startsWith("Tick 2,"));
  if (seen[1]?.[0].at(-1)?.role !== "tool" || !next) throw new Error("The two requests were not found.");
  return { sameTurn: seen[1][0], nextTick: next[0], tools: next[1] };
}

function without(messages: Messages, index: number, part: string | RegExp): Messages {
  return messages.map((message, i) => {
    if (i !== index) return message;
    const content = message.content.replace(part, "");
    if (content === message.content) throw new Error(`Not in the prompt: ${part}`);
    return { ...message, content };
  });
}

/** What Nora receives, and the limit of tokens for her answer. */
function variantsOf({ sameTurn, nextTick }: Awaited<ReturnType<typeof requestsOf>>): Record<string, [Messages, number]> {
  const end = nextTick.length - 1;
  const forgotten = without(nextTick, 0, MEMORY);
  const format = nextTick[end]!.content.slice(nextTick[end]!.content.indexOf(FORMAT));
  return {
    sameTurn: [sameTurn, LIMIT],
    nextTick: [nextTick, LIMIT],
    // The same list, as the result of a call and not as text in the memory.
    history: [[...forgotten.slice(0, end), ...sameTurn.slice(-2), forgotten[end]!], LIMIT],
    noNaming: [without(nextTick, end, `\n${NAMING}`), LIMIT],
    noFormat: [without(nextTick, end, format), LIMIT],
    longer: [nextTick, 4000],
  };
}

async function main(): Promise<void> {
  const [model, count, file, first = "101"] = process.argv.slice(2);
  if (!model || !Number(count) || !file) throw new Error("Use: text-calls.ts <model> <answers per variant> <file.jsonl> [first replica]");
  const ask = localModel(model);
  const done = new Set((existsSync(file) ? readFileSync(file, "utf-8").trim().split("\n").filter(Boolean) : []).map((line) => {
    const { replica, variant } = JSON.parse(line) as { replica: number; variant: string };
    return `${replica} ${variant}`;
  }));
  for (let i = 0; i < Number(count); i++) {
    const staff = i % 2 === 0 ? "single" : "team";
    const replica = Number(first) + i;
    const requests = await requestsOf(staff, replica);
    const variants = Object.entries(variantsOf(requests));
    // Another order each time, so that no variant always comes first.
    for (const [variant, [messages, maxTokens]] of [...variants.slice(i % variants.length), ...variants.slice(0, i % variants.length)]) {
      if (done.has(`${replica} ${variant}`)) continue;
      const answer = await ask(messages, requests.tools, maxTokens);
      appendFileSync(file, `${JSON.stringify({ model, staff, replica, variant, ...answer })}\n`);
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
