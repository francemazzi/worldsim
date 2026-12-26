import type { WorldEngineRuntime } from "./WorldEngineRuntime.js";

/** Takes a stopped agent out of the world: nobody can perceive, find or write to it any more. */
export function retireAgent(runtime: WorldEngineRuntime, agentId: string): void {
  runtime.agentRegistry.remove(agentId);
  runtime.personAgents = runtime.personAgents.filter((agent) => agent.id !== agentId);
  runtime.controlAgents = runtime.controlAgents.filter((agent) => agent.id !== agentId);
  runtime.perceptionEngine.unregister(agentId);
  runtime.locationIndex.remove(agentId);
  runtime.needsTracker.remove(agentId);
  runtime.messageBus.removeRecipient(agentId);
  const conversation = runtime.conversationManager.getConversationForAgent(agentId);
  if (conversation) runtime.conversationManager.endConversation(conversation.id);
}
