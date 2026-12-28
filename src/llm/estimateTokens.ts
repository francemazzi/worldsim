import type { AgentMessage } from "../types/AgentTypes.js";
import type { AgentTool } from "../types/PluginTypes.js";

const CHARACTERS_PER_TOKEN = 4;

export function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / CHARACTERS_PER_TOKEN);
}

/**
 * Tokens of a request before it is sent: about one for every 4 characters of
 * messages and tools, plus the longest answer allowed. Real counts depend on
 * the model and the language.
 */
export function estimateRequestTokens(
  messages: readonly AgentMessage[],
  tools: readonly AgentTool[] = [],
  maxOutputTokens = 0,
): number {
  let characters = 0;
  for (const { content, toolCalls } of messages) {
    characters += content.length + (toolCalls ? JSON.stringify(toolCalls).length : 0);
  }
  for (const { name, description, inputSchema } of tools) {
    characters += name.length + description.length + JSON.stringify(inputSchema).length;
  }
  return Math.ceil(characters / CHARACTERS_PER_TOKEN) + maxOutputTokens;
}
