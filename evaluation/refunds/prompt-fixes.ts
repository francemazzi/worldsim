/**
 * Which change to the prompt brings the tool calls back, without losing the words of an agent?
 *
 *   npx tsx evaluation/refunds/prompt-fixes.ts <model> <answers per version> <file.jsonl> [first replica] [versions]
 *
 * For a local Ollama, in Italian. Every version is made here. `today` is the prompt from before the reminder, and
 * `reminder` is what WorldSim writes since.
 * Two situations of Nora, both at the beginning of a new tick:
 * - `act`: she has the list of the open requests, and the right move is to close one with a tool call;
 * - `talk`: only a refund that Tom must approve is left, and the right move is to ask him, in valid JSON.
 * `[versions]` measures only some of them, for example `today,reminder`.
 * An answer that is already in the file is not asked again, so a measurement can be stopped and continued.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { parseAgentAction } from "../../src/agents/internal/ActionParser.js";
import type { ToolCall } from "../../src/llm/LLMAdapter.js";
import { APPROVAL_ABOVE, casesOf, mustBePaid, runRefunds, type Staff } from "./experiment.js";
import { localModel, type Ask, type Messages, type Tools } from "./local-model.js";
import { promptVersions, replaced } from "./prompt-versions.js";

const LIMIT = 1500;
const { format: FORMAT, reminded, withTrueNaming } = promptVersions("it");
const MEMORY = "--- MEMORIA RECENTE ---\n";
const CONDITIONAL = "Se ti serve uno strumento, chiamalo con una tool call. Altrimenti rispondi SOLO con un oggetto JSON valido.";

const SECOND_STEP = "Non hai chiamato strumenti. Scrivi quello che hai appena deciso di dire o fare.";

const SITUATIONS = ["act", "talk"] as const;
type Situation = (typeof SITUATIONS)[number];

/** What WorldSim sent to Nora at the beginning of tick 2. In `talk` she has closed all she can in tick 1. */
async function nextTick(situation: Situation, staff: Staff, replica: number): Promise<{ messages: Messages; tools: Tools }> {
  const call = (name: string, args: Record<string, unknown> = {}): ToolCall => ({ id: `call_${name}_${String(args["order"] ?? "")}`, name, arguments: args });
  const closing = casesOf(replica).flatMap((one) => (!mustBePaid(one)
    ? [call("decline_request", { order: one.order })]
    : one.euros <= APPROVAL_ABOVE ? [call("pay_refund", { order: one.order, euros: one.euros })] : []));
  const steps = situation === "act" ? [[call("list_requests")]] : [[call("list_requests")], closing, [call("list_requests")]];
  let found: { messages: Messages; tools: Tools } | undefined;
  await runRefunds({
    staff, rule: "enforced", prompt: "before", locale: "it", replica, ticks: 2, llm: { baseURL: "http://unused.test", apiKey: "none", model: "mock" },
    model: (id) => ({
      chat: async () => ({ content: "" }),
      chatWithTools: async (messages, tools) => {
        if (id !== "nora") return { content: "" };
        if (messages.at(-1)?.content.startsWith("Tick 2,")) found ??= { messages: structuredClone(messages), tools: [...tools] };
        const toolCalls = steps.shift();
        return toolCalls ? { content: "", toolCalls } : { content: "" };
      },
    }),
  });
  if (!found) throw new Error("The request of the next tick was not found.");
  return found;
}

/** The prompt of then in its parts, and the three versions made from them. */
function versionsOf(messages: Messages, tools: Tools): Record<string, (ask: Ask) => ReturnType<Ask>> {
  const [system, ...rest] = messages;
  const last = rest.pop();
  if (!system || !last) throw new Error("The prompt has no last message.");
  const text = withTrueNaming(last.content);
  const start = text.indexOf(FORMAT);
  if (start < 0) throw new Error("The prompt has no format.");
  const [facts, format] = [text.slice(0, start).trimEnd(), text.slice(start)];
  const free = [system, ...rest, { ...last, content: facts }];
  return {
    today: (ask) => ask(messages, tools, LIMIT),
    // The format of the answer comes before the memory, and the prompt ends with the tools and what to do.
    moved: (ask) => ask([
      { ...system, content: replaced(system.content, MEMORY, `${format}\n\n${MEMORY}`) }, ...rest, { ...last, content: facts },
    ], tools, LIMIT),
    // The same prompt, with one more line at the end.
    reminder: (ask) => ask([system, ...rest, { ...last, content: reminded(last.content) }], tools, LIMIT),
    // First the tools without a format. Only an agent that calls none is asked for its answer in JSON.
    twoSteps: async (ask) => {
      const first = await ask(free, tools, LIMIT);
      if (first.result === "called" || first.result === "broken") return first;
      const second = await ask([
        ...free,
        ...(first.content.trim() ? [{ role: "assistant" as const, content: first.content }] : []),
        { role: "user", content: `${SECOND_STEP}\n\n${replaced(format, CONDITIONAL, "Rispondi SOLO con un oggetto JSON valido.")}` },
      ], tools, LIMIT, false);
      return { ...second, outputTokens: first.outputTokens + second.outputTokens, first };
    },
  };
}

async function main(): Promise<void> {
  const [model, count, file, first = "201", only = ""] = process.argv.slice(2);
  if (!model || !Number(count) || !file) throw new Error("Use: prompt-fixes.ts <model> <answers per version> <file.jsonl> [first replica] [versions]");
  const ask = localModel(model);
  const chosen = only.split(",").filter(Boolean);
  const keyOf = (of: string, replica: number, situation: string, version: string) => `${of} ${replica} ${situation} ${version}`;
  const done = new Set((existsSync(file) ? readFileSync(file, "utf-8").trim().split("\n").filter(Boolean) : []).map((line) => {
    const { model: of, replica, situation, version } = JSON.parse(line) as { model: string; replica: number; situation: string; version: string };
    return keyOf(of, replica, situation, version);
  }));
  for (let i = 0; i < Number(count); i++) {
    const replica = Number(first) + i;
    for (const situation of SITUATIONS) {
      // Alone there is nobody to ask, so `talk` is always in the team.
      const staff = situation === "act" && i % 2 === 0 ? "single" : "team";
      const { messages, tools } = await nextTick(situation, staff, replica);
      const all = versionsOf(messages, tools);
      const unknown = chosen.find((name) => !(name in all));
      if (unknown) throw new Error(`Unknown version: ${unknown}`);
      const versions = Object.entries(all).filter(([name]) => chosen.length === 0 || chosen.includes(name));
      // Another order each time, so that no version always comes first.
      for (const [version, answerOf] of [...versions.slice(i % versions.length), ...versions.slice(0, i % versions.length)]) {
        if (done.has(keyOf(model, replica, situation, version))) continue;
        const answer = await answerOf(ask);
        // Read as the engine does. `null` is an answer that WorldSim cannot use.
        const action = answer.result === "called" ? undefined : parseAgentAction(answer.content);
        const read = !action ? undefined : action.valid ? action.actionType : null;
        appendFileSync(file, `${JSON.stringify({ model, staff, replica, situation, version, action: read, ...answer })}\n`);
      }
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
