/** The prompt that WorldSim writes, which ends with a reminder, and the one from before the reminder, made from it. */
import type { AgentMessage } from "../../src/types/AgentTypes.js";
import type { Locale } from "../../src/types/LocaleTypes.js";

export const PROMPTS = ["before", "reminder"] as const;
export type Prompt = (typeof PROMPTS)[number];

const TEXTS = {
  en: {
    format: "ANSWER RULES:",
    naming: "To use them, the system calls them automatically if you mention them in context.",
    trueNaming: "To use them, make a tool call: writing the name in the text does not run them.",
    reminder: "\n\nBEFORE YOU ANSWER: if you have to use a tool, make the tool call and do not write this JSON. "
      + "A tool written in the text is not run.",
  },
  it: {
    format: "REGOLE DI RISPOSTA:",
    naming: "Per usarli, il sistema li chiamera automaticamente se li menzioni nel contesto.",
    trueNaming: "Per usarli fai una tool call: scriverne il nome nel testo non li esegue.",
    reminder: "\n\nPRIMA DI RISPONDERE: se devi usare uno strumento, fai la tool call e non scrivere questo JSON. "
      + "Uno strumento scritto nel testo non viene eseguito.",
  },
} satisfies Record<Locale, unknown>;

export function replaced(text: string, part: string, by: string): string {
  if (!text.includes(part)) throw new Error(`Not in the prompt: ${part}`);
  return text.replace(part, () => by);
}

export function promptVersions(locale: Locale) {
  const { format, naming, trueNaming, reminder } = TEXTS[locale];
  const withTrueNaming = (text: string) => replaced(text, naming, trueNaming);
  return {
    /** Where the format of the answer begins, in the message that opens a turn. */
    format,
    /** The false sentence of before: it said that naming a tool is enough. */
    naming,
    withTrueNaming,
    reminded: (text: string) => `${withTrueNaming(text)}${reminder}`,
    /** Every call of a turn has the message that opened it, so the change is in the same place in all of them. */
    withoutReminder(messages: AgentMessage[]): AgentMessage[] {
      const at = messages.findIndex(({ role, content }) => role === "user" && content.includes(format));
      if (at < 0) throw new Error("The prompt has no format.");
      return messages.map((message, i) => (i === at
        ? { ...message, content: replaced(replaced(message.content, trueNaming, naming), reminder, "") } : message));
    },
  };
}
