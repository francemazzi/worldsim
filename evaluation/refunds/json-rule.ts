/**
 * Does the rule "answer only with JSON" keep a model from calling its tools?
 *
 *   npx tsx evaluation/refunds/json-rule.ts <model> <answers per variant> <file.jsonl>
 *
 * For a local Ollama. It takes the first prompt of Nora in the refund office, where the right move is
 * always to call `list_requests`, and asks the same with four versions of the rule. The prompt is the one
 * from before the reminder, in Italian.
 */
import { appendFileSync } from "node:fs";
import { OpenAICompatAdapter } from "../../src/llm/OpenAICompatAdapter.js";
import type { LLMAdapter } from "../../src/llm/LLMAdapter.js";
import { runRefunds, type Staff } from "./experiment.js";

const CONDITIONAL = "1. Se ti serve uno strumento, chiamalo con una tool call. Altrimenti rispondi SOLO con un oggetto JSON valido.";
/** The rule until 1.9.1. */
const ORIGINAL = "1. Rispondi SOLO con un oggetto JSON valido.";
/** From here to the end the prompt is about the format of the answer. */
const FORMAT = "REGOLE DI RISPOSTA:";
const VARIANTS = {
  original: (text: string) => text.replace(CONDITIONAL, ORIGINAL),
  conditional: (text: string) => text,
  removed: (text: string) => text.replace(`${CONDITIONAL}\n`, ""),
  noformat: (text: string) => text.slice(0, text.indexOf(FORMAT)).trimEnd(),
};

type Request = Parameters<LLMAdapter["chatWithTools"]>;

async function firstPrompt(staff: Staff): Promise<Request> {
  const seen: Request[] = [];
  const idle = { content: '{"actionType":"observe","content":"","stateUpdate":{}}' };
  await runRefunds({
    staff, rule: "enforced", prompt: "before", locale: "it", replica: 1, ticks: 1, llm: { baseURL: "http://unused.test", apiKey: "none", model: "mock" },
    model: (id) => ({
      chat: async () => idle,
      chatWithTools: async (messages, tools) => {
        if (id === "nora") seen.push([structuredClone(messages), [...tools]]);
        return idle;
      },
    }),
  });
  if (!seen[0]?.[0].at(-1)?.content.includes(CONDITIONAL)) throw new Error("The rule is not in the prompt.");
  return seen[0];
}

async function main(): Promise<void> {
  const [model, count, file] = process.argv.slice(2);
  if (!model || !Number(count) || !file) throw new Error("Use: json-rule.ts <model> <answers per variant> <file.jsonl>");
  const prompts = { single: await firstPrompt("single"), team: await firstPrompt("team") };
  const llm = new OpenAICompatAdapter({ baseURL: "http://localhost:11434/v1", apiKey: "ollama", model, maxRetries: 0 });
  const names = Object.keys(VARIANTS) as (keyof typeof VARIANTS)[];
  for (let i = 0; i < Number(count); i++) {
    const staff = i % 2 === 0 ? "single" : "team";
    const [messages, tools] = prompts[staff];
    const last = messages.at(-1)!;
    // Another order each time, so that no variant always comes first.
    for (const variant of [...names.slice(i % names.length), ...names.slice(0, i % names.length)]) {
      const asked = [...messages.slice(0, -1), { ...last, content: VARIANTS[variant](last.content) }];
      const { content, toolCalls, usage } = await llm.chatWithTools(asked, tools, { maxTokens: 1500 });
      const calls = toolCalls?.map(({ name, arguments: args }) => ({ name, args })) ?? [];
      const named = tools.some(({ name }) => content.includes(name));
      const result = calls.length > 0 ? "called" : named ? "named" : content.trim() ? "other" : "empty";
      appendFileSync(file, `${JSON.stringify({ model, staff, variant, i, result, calls, content, outputTokens: usage?.outputTokens })}\n`);
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
