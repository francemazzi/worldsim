import { z } from "zod";

export const worldCapabilitySchema = z.enum(["messaging", "calls", "travel"]);

export const MAX_PAYLOAD_CHARS = 65_536;

/** Ids travel as `worldId:agentId`, so neither part may contain the separator (ADR 001). */
const idSchema = z.string().min(1).max(256).refine((id) => !id.includes(":"), {
  message: "must not contain \":\"",
});

function isWithinPayloadLimit(payload: unknown): boolean {
  try {
    return (JSON.stringify(payload) ?? "").length <= MAX_PAYLOAD_CHARS;
  } catch {
    return false; // cannot be serialized, so it cannot come from another process either
  }
}

export const worldNodeSchema = z.object({
  worldId: idSchema,
  displayName: z.string().min(1),
  coordinates: z
    .object({ lat: z.number(), lng: z.number() })
    .optional(),
  capabilities: z.array(worldCapabilitySchema),
  endpoint: z.string().optional(),
});

export const crossWorldChannelSchema = z.enum([
  "sms",
  "email",
  "call_request",
  "call_turn",
  "system",
  "resume",
]);

export const crossWorldEnvelopeSchema = z.object({
  id: z.string().min(1).max(1024),
  fromWorldId: idSchema,
  toWorldId: idSchema,
  fromAgentId: idSchema,
  toAgentId: idSchema,
  channel: crossWorldChannelSchema,
  payload: z.unknown().refine(isWithinPayloadLimit, {
    message: `must serialize to at most ${MAX_PAYLOAD_CHARS} characters`,
  }),
  sentAtTick: z.number().int().nonnegative(),
  sentAtRealTime: z.string().min(1).max(64),
  correlationId: z.string().max(256).optional(),
});

export const travelModeSchema = z.enum(["car", "train", "plane", "walk"]);

export const travelOptionSchema = z.object({
  kind: travelModeSchema,
  estimatedTicks: z.number().int().nonnegative(),
  energyCost: z.number().nonnegative(),
});

export const travelEdgeSchema = z.object({
  fromWorldId: z.string().min(1),
  toWorldId: z.string().min(1),
  modes: z.array(travelOptionSchema).min(1),
});
