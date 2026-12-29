import { z } from "zod";

import { DEFAULT_LOCALE } from "../../prompts/locale.js";
import type { Locale } from "../../types/LocaleTypes.js";
import { crossWorldTexts } from "./sendCrossWorldMessageTexts.js";
import type { AgentTool } from "../../types/PluginTypes.js";
import type { WorldContext } from "../../types/WorldTypes.js";
import type { MessageBus } from "../../messaging/MessageBus.js";
import { createMessageId } from "../../messaging/MessageBus.js";
import type { Message, MessageType } from "../../messaging/Message.js";
import { format, isFederatedAgentId } from "../../federation/FederatedAgentId.js";

const inputSchema = z.object({
  targetAgent: z
    .string()
    .min(3)
    .refine((s) => s.includes(":"), {
      message: "targetAgent must look like \"worldId:agentId\"",
    }),
  channel: z.enum(["sms", "email"]),
  content: z.string().min(1).max(2000),
});

export interface SendCrossWorldMessageOptions {
  worldId: string;
  messageBus: MessageBus;
}

const CHANNEL_TO_MESSAGE_TYPE: Record<"sms" | "email", MessageType> = {
  sms: "sms",
  // Until a dedicated "email" MessageType is introduced we surface emails
  // as system messages so existing UI/log code routes them sensibly.
  email: "system",
};

export function createSendCrossWorldMessageTool(
  options: SendCrossWorldMessageOptions,
  locale: Locale = DEFAULT_LOCALE,
): AgentTool {
  const t = crossWorldTexts[locale];
  const { keys: k } = t;
  return {
    name: "send_cross_world_message",
    // The other world is simulated too. The FederationBus sends nothing while a run is repeated.
    effect: "simulated-write",
    description: t.description,
    inputSchema: {
      type: "object",
      properties: {
        targetAgent: {
          type: "string",
          description: t.targetAgent,
        },
        channel: {
          type: "string",
          enum: ["sms", "email"],
          description: t.channel,
        },
        content: {
          type: "string",
          description: t.content,
        },
      },
      required: ["targetAgent", "channel", "content"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const parsed = inputSchema.safeParse(input);
      if (!parsed.success) {
        return { [k.error]: parsed.error.issues[0]?.message ?? t.invalidInput };
      }
      const { targetAgent, channel, content } = parsed.data;

      const senderAgentId = (ctx.metadata?.currentAgentId as string) ?? "";
      if (!senderAgentId) return { [k.error]: t.unknownSender };

      if (!isFederatedAgentId(targetAgent)) {
        return { [k.error]: t.invalidId(targetAgent) };
      }
      const senderFederatedId = format(options.worldId, senderAgentId);
      if (targetAgent === senderFederatedId) {
        return { [k.error]: t.toSelf };
      }

      const message: Message = {
        id: createMessageId(),
        from: senderAgentId,
        to: targetAgent,
        type: CHANNEL_TO_MESSAGE_TYPE[channel],
        content,
        tick: ctx.tickCount,
        metadata: {
          federationChannel: channel,
        },
      };

      // MessageBus delegates to the FederationBus when `to` is external.
      options.messageBus.publish(message);

      return {
        [k.sent]: true,
        [k.to]: targetAgent,
        [k.channel]: channel,
        [k.note]: t.delivery,
      };
    },
  };
}
