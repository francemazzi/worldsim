import type { WorldSimPlugin, AgentTool } from "../../types/PluginTypes.js";
import type { WorldContext } from "../../types/WorldTypes.js";
import type { AssetStore } from "../../types/AssetTypes.js";
import type { MessageBus } from "../../messaging/MessageBus.js";
import { createMessageId } from "../../messaging/MessageBus.js";
import type { Message } from "../../messaging/Message.js";
import type { ConversationManager } from "../../messaging/ConversationManager.js";
import {
  PhoneDirectory,
  getAgentPhone,
  getPhoneMetadata,
} from "../../messaging/phone/PhoneDirectory.js";
import { DEFAULT_LOCALE, perLocale } from "../../prompts/locale.js";
import type { Locale } from "../../types/LocaleTypes.js";
import { phoneTexts } from "./locales/phone.js";

export interface PhonePluginOptions {
  assetStore: AssetStore;
  messageBus: MessageBus;
  conversationManager: ConversationManager;
  /** Hard cap for SMS body length (default: 480 characters, ~3 SMS). */
  maxSmsLength?: number | undefined;
  /** Hard cap for a single spoken line during a call (default: 800 chars). */
  maxCallLineLength?: number | undefined;
}

interface AgentPhoneSnapshot {
  agentId: string;
  phoneNumber: string;
}

async function getAgentPhoneSnapshot(
  store: AssetStore,
  agentId: string,
): Promise<AgentPhoneSnapshot | null> {
  const phone = await getAgentPhone(store, agentId);
  if (!phone) return null;
  const meta = getPhoneMetadata(phone);
  if (!meta) return null;
  return { agentId, phoneNumber: meta.phoneNumber };
}

interface PhoneToolOptions {
  assetStore: AssetStore;
  messageBus: MessageBus;
  conversationManager: ConversationManager;
  directory: PhoneDirectory;
  maxSmsLength: number;
  maxCallLineLength: number;
}

function buildTools(options: PhoneToolOptions, locale: Locale): AgentTool[] {
  const t = phoneTexts[locale];
  const { keys: k } = t;
  const { assetStore, messageBus, conversationManager, directory, maxSmsLength, maxCallLineLength } = options;

  /** Who an SMS or a call would reach, or why it cannot. */
  async function findRecipient(toPhoneNumber: unknown, ctx: WorldContext, own: { none: string; same: string }) {
    const sender = await getAgentPhoneSnapshot(assetStore, (ctx.metadata?.currentAgentId as string) ?? "");
    if (!sender) return { problem: own.none };
    const targetNumber = String(toPhoneNumber ?? "").trim();
    if (targetNumber === sender.phoneNumber) return { problem: own.same };
    const recipientId = await directory.resolve(targetNumber);
    if (!recipientId) return { problem: t.noNumber(targetNumber) };
    if (!(await directory.isReachable(recipientId))) {
      return { problem: t.unreachable(targetNumber) };
    }
    return { recipientId };
  }

  return [
    {
      name: "send_sms",
      effect: "simulated-write",
      description: t.sendSms,
      inputSchema: {
        type: "object",
        properties: {
          toPhoneNumber: {
            type: "string",
            description: t.smsNumber,
          },
          body: {
            type: "string",
            description: t.smsBody,
          },
        },
        required: ["toPhoneNumber", "body"],
      },
      async validate(input: unknown, ctx: WorldContext) {
        const found = await findRecipient((input as { toPhoneNumber: unknown }).toPhoneNumber, ctx, {
          none: t.noPhoneForSms,
          same: t.smsToSelf,
        });
        return found.problem;
      },
      async execute(input: unknown, ctx: WorldContext) {
        const { toPhoneNumber, body } = input as { toPhoneNumber: string; body: string };
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";
        if (!agentId) return { [k.error]: t.unknownSender };

        const sender = await getAgentPhoneSnapshot(assetStore, agentId);
        if (!sender) {
          return { [k.error]: t.noPhoneForSms };
        }

        const text = String(body ?? "").trim();
        if (text === "") return { [k.error]: t.emptySms };
        const truncated = text.length > maxSmsLength ? text.slice(0, maxSmsLength) : text;

        const targetNumber = String(toPhoneNumber ?? "").trim();
        if (targetNumber === sender.phoneNumber) {
          return { [k.error]: t.smsToSelf };
        }

        const recipientId = await directory.resolve(targetNumber);
        if (!recipientId) {
          return { [k.error]: t.noNumber(targetNumber) };
        }
        if (!(await directory.isReachable(recipientId))) {
          return { [k.error]: t.recipientUnreachable(targetNumber) };
        }

        const message: Message = {
          id: createMessageId(),
          from: agentId,
          to: recipientId,
          type: "sms",
          content: truncated,
          tick: ctx.tickCount,
          metadata: {
            channel: "sms",
            fromNumber: sender.phoneNumber,
            toNumber: targetNumber,
          },
        };
        messageBus.publish(message);

        return {
          [k.sent]: true,
          [k.to]: recipientId,
          [k.number]: targetNumber,
          [k.text]: truncated,
          ...(truncated.length < text.length ? { [k.note]: t.cutSms } : {}),
        };
      },
    },

    {
      name: "start_call",
      effect: "simulated-write",
      description: t.startCall,
      inputSchema: {
        type: "object",
        properties: {
          toPhoneNumber: {
            type: "string",
            description: t.callNumber,
          },
        },
        required: ["toPhoneNumber"],
      },
      async validate(input: unknown, ctx: WorldContext) {
        const found = await findRecipient((input as { toPhoneNumber: unknown }).toPhoneNumber, ctx, {
          none: t.noPhoneForCall,
          same: t.callToSelf,
        });
        return found.problem;
      },
      async execute(input: unknown, ctx: WorldContext) {
        const { toPhoneNumber } = input as { toPhoneNumber: string };
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";
        if (!agentId) return { [k.error]: t.unknownCaller };

        const caller = await getAgentPhoneSnapshot(assetStore, agentId);
        if (!caller) return { [k.error]: t.noPhoneForCall };

        const targetNumber = String(toPhoneNumber ?? "").trim();
        if (targetNumber === caller.phoneNumber) {
          return { [k.error]: t.callToSelf };
        }

        const calleeId = await directory.resolve(targetNumber);
        if (!calleeId) {
          return { [k.error]: t.noNumber(targetNumber) };
        }
        if (!(await directory.isReachable(calleeId))) {
          return { [k.error]: t.unreachable(targetNumber) };
        }

        // "Busy" signal: either party is already in an active conversation/call.
        if (conversationManager.getConversationForAgent(agentId)) {
          return { [k.error]: t.alreadyTalking };
        }
        if (conversationManager.getConversationForAgent(calleeId)) {
          return { [k.error]: t.busy(targetNumber) };
        }

        const conv = conversationManager.startCall({
          callerId: agentId,
          calleeId,
          callerNumber: caller.phoneNumber,
          calleeNumber: targetNumber,
          tick: ctx.tickCount,
        });
        if (!conv) {
          return { [k.error]: t.noCall };
        }

        // Notify the callee so they see the incoming call next tick.
        messageBus.publish({
          id: createMessageId(),
          from: agentId,
          to: calleeId,
          type: "call_transcript",
          content: t.incomingCall(caller.phoneNumber),
          tick: ctx.tickCount,
          metadata: {
            channel: "call",
            callId: conv.id,
            fromNumber: caller.phoneNumber,
            toNumber: targetNumber,
            participants: [agentId, calleeId],
            system: true,
          },
        });

        return {
          [k.callStarted]: true,
          callId: conv.id,
          [k.called]: calleeId,
          [k.number]: targetNumber,
          [k.note]: t.callNote,
        };
      },
    },

    {
      name: "speak_in_call",
      effect: "simulated-write",
      description: t.speakInCall,
      inputSchema: {
        type: "object",
        properties: {
          line: {
            type: "string",
            description: t.line,
          },
        },
        required: ["line"],
      },
      async execute(input: unknown, ctx: WorldContext) {
        const { line } = input as { line: string };
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";
        if (!agentId) return { [k.error]: t.unknownSpeaker };

        const conv = conversationManager.getConversationForAgent(agentId);
        if (!conv || conv.metadata?.kind !== "call") {
          return { [k.error]: t.notInCall };
        }

        const canSpeak = conversationManager.canSpeak(agentId);
        if (!canSpeak.allowed) {
          return { [k.error]: `${t.notYourTurn} ${canSpeak.reason ?? ""}`.trim() };
        }

        const text = String(line ?? "").trim();
        if (text === "") return { [k.error]: t.silent };
        const truncated = text.length > maxCallLineLength ? text.slice(0, maxCallLineLength) : text;

        const speakerPhone = await getAgentPhoneSnapshot(assetStore, agentId);
        const speakerNumber =
          speakerPhone?.phoneNumber
          ?? (conv.metadata?.callerNumber && conv.initiatorId === agentId
            ? conv.metadata.callerNumber
            : conv.metadata?.calleeNumber);

        const recipients = conv.participantIds.filter((id) => id !== agentId);
        for (const recipientId of recipients) {
          messageBus.publish({
            id: createMessageId(),
            from: agentId,
            to: recipientId,
            type: "call_transcript",
            content: truncated,
            tick: ctx.tickCount,
            metadata: {
              channel: "call",
              callId: conv.id,
              ...(speakerNumber ? { fromNumber: speakerNumber } : {}),
              participants: conv.participantIds,
            },
          });
        }

        conversationManager.advanceTurn(conv.id, agentId, ctx.tickCount);

        return {
          [k.said]: truncated,
          callId: conv.id,
          [k.to]: recipients,
          ...(truncated.length < text.length ? { [k.note]: t.cutLine } : {}),
        };
      },
    },

    {
      name: "hang_up",
      effect: "simulated-write",
      description: t.hangUp,
      inputSchema: {
        type: "object",
        properties: {},
        required: [],
      },
      async execute(_input: unknown, ctx: WorldContext) {
        const agentId = (ctx.metadata?.currentAgentId as string) ?? "";
        if (!agentId) return { [k.error]: t.unknownAgent };

        const conv = conversationManager.getConversationForAgent(agentId);
        if (!conv || conv.metadata?.kind !== "call") {
          return { [k.note]: t.nothingToHangUp };
        }

        const recipients = conv.participantIds.filter((id) => id !== agentId);
        const callId = conv.id;

        for (const recipientId of recipients) {
          messageBus.publish({
            id: createMessageId(),
            from: agentId,
            to: recipientId,
            type: "call_transcript",
            content: t.callEnded,
            tick: ctx.tickCount,
            metadata: {
              channel: "call",
              callId,
              participants: conv.participantIds,
              system: true,
            },
          });
        }

        conversationManager.endCall(callId);

        return {
          [k.hungUp]: true,
          callId,
        };
      },
    },
  ];
}

export class PhonePlugin implements WorldSimPlugin {
  readonly name = "phone";
  readonly version = "1.0.0";
  readonly parallel = true;

  /** The tools in the language of the world. */
  readonly toolsIn: (locale: Locale) => AgentTool[];
  private readonly directory: PhoneDirectory;

  constructor(options: PhonePluginOptions) {
    this.directory = new PhoneDirectory(options.assetStore);
    this.toolsIn = perLocale((locale) => buildTools({
      assetStore: options.assetStore,
      messageBus: options.messageBus,
      conversationManager: options.conversationManager,
      directory: this.directory,
      maxSmsLength: options.maxSmsLength ?? 480,
      maxCallLineLength: options.maxCallLineLength ?? 800,
    }, locale));
  }

  get tools(): AgentTool[] {
    return this.toolsIn(DEFAULT_LOCALE);
  }

  /** Read-only access to the phone directory (useful for external lookups/tests). */
  getDirectory(): PhoneDirectory {
    return this.directory;
  }
}
