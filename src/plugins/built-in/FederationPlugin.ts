import type { WorldSimPlugin, AgentTool } from "../../types/PluginTypes.js";
import type { MessageBus } from "../../messaging/MessageBus.js";
import { DEFAULT_LOCALE, perLocale } from "../../prompts/locale.js";
import type { Locale } from "../../types/LocaleTypes.js";
import { createSendCrossWorldMessageTool } from "../../agents/tools/sendCrossWorldMessage.js";

export interface FederationPluginOptions {
  worldId: string;
  messageBus: MessageBus;
}

/**
 * Built-in plugin auto-registered by `WorldEngine` when the world joins a
 * federation (`config.federation` is set). Exposes the agent tools that
 * deal with cross-world communication. Future phases add `lookup_agent`
 * (Phase 2), `initiate_call`/`respond_to_call`/`end_call` (Phase 3), and
 * `travel_to_world` (Phase 4) under the same plugin.
 */
export class FederationPlugin implements WorldSimPlugin {
  readonly name = "federation";
  readonly version = "1.0.0";
  readonly parallel = true;

  /** The tools in the language of the world. */
  readonly toolsIn: (locale: Locale) => AgentTool[];

  constructor(options: FederationPluginOptions) {
    this.toolsIn = perLocale((locale) => [createSendCrossWorldMessageTool(options, locale)]);
  }

  get tools(): AgentTool[] {
    return this.toolsIn(DEFAULT_LOCALE);
  }
}
