import type { AgentTool } from "../types/PluginTypes.js";
import type { ToolEffect } from "../types/ToolTypes.js";

export function effectOf(tool: AgentTool): ToolEffect | undefined {
  return tool.effect ?? (tool.readOnly ? "read" : undefined);
}

/** It changes nothing, in the world or outside it: it can run without approval. */
export function isReadOnly(tool: AgentTool): boolean {
  return tool.readOnly ?? tool.effect === "read";
}

/** The same tool with a declared effect, for tools you cannot change. */
export function declareToolEffect(tool: AgentTool, effect: ToolEffect): AgentTool {
  return Object.create(tool, { effect: { value: effect, enumerable: true } }) as AgentTool;
}

export function checkToolEffects(tools: AgentTool[], undeclared: "warn" | "reject"): void {
  const names = [...new Set(tools.filter((tool) => !effectOf(tool)).map((tool) => tool.name))];
  if (names.length === 0) return;
  const message = `These tools do not declare an effect: ${names.join(", ")}. `
    + 'Set effect to "read", "simulated-write" or "external", or use declareToolEffect().';
  if (undeclared === "reject") throw new Error(message);
  console.warn(`[WorldEngine] ${message} The calls of one that reaches outside the simulation are not recorded.`);
}
