import type { Locale } from "../../types/LocaleTypes.js";

const en = {
  keys: { error: "error", note: "note", sent: "sent", to: "to", channel: "channel" },
  description: "Send a message (SMS or email) to an agent who lives in another world of the federation. Give the recipient as \"worldId:agentId\" (e.g. \"rome:luca\"). The message is delivered at the first useful tick of the other world.",
  targetAgent: "Federated identifier of the recipient, in the form \"worldId:agentId\".",
  channel: "Channel of the message.",
  content: "Text of the message (at most 2000 characters).",
  invalidInput: "Invalid input.",
  unknownSender: "Unknown sender.",
  invalidId: (id: string): string => `"${id}" is not a valid FederatedAgentId.`,
  toSelf: "You cannot send yourself a cross-world message.",
  delivery: "The message will be delivered at the first useful tick of the recipient's world.",
};

const it: typeof en = {
  keys: { error: "errore", note: "nota", sent: "inviato", to: "a", channel: "canale" },
  description: "Invia un messaggio (SMS o email) a un agente che vive in un altro world della federazione. Il destinatario deve essere indicato come \"worldId:agentId\" (es. \"roma:luca\"). Il messaggio sarà consegnato al primo tick utile dell'altro world.",
  targetAgent: "Identificatore federato del destinatario, formato \"worldId:agentId\".",
  channel: "Canale del messaggio.",
  content: "Testo del messaggio (max 2000 caratteri).",
  invalidInput: "Input non valido.",
  unknownSender: "Mittente sconosciuto.",
  invalidId: (id) => `"${id}" non è un FederatedAgentId valido.`,
  toSelf: "Non puoi inviarti un messaggio cross-world.",
  delivery: "Il messaggio sarà consegnato al primo tick utile del world destinatario.",
};

export const crossWorldTexts: Record<Locale, typeof en> = { en, it };
