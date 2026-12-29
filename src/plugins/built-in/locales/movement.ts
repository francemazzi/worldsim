import type { Locale } from "../../../types/LocaleTypes.js";

const en = {
  /** Names of the fields in the results. */
  keys: {
    error: "error", note: "note", place: "place", moved: "moved", mode: "mode", from: "from", to: "to",
    toward: "toward", newPosition: "newPosition", radius: "radius", agents: "agents", distanceKm: "distanceKm",
  },
  getMyLocation: "Check your current position (GPS coordinates and name of the place).",
  noPosition: "Your position is not available.",
  moveToCoordinates: "Move to a specific position by giving its GPS coordinates. You can also name the place.",
  latitude: "Latitude of the destination",
  longitude: "Longitude of the destination",
  label: "Name of the place (optional, e.g. 'Marco's bar', 'village square')",
  invalidCoordinates: "Invalid coordinates.",
  notAllowed: "This move is not allowed.",
  moveTowardAgent: "Get closer to another agent. You can say at what distance to stop (in km).",
  targetAgentId: "ID of the agent to move toward",
  stopDistanceKm: "Distance at which to stop (km, default: 0 = same position)",
  noAgentPosition: (id: string): string => `The position of agent '${id}' is not available.`,
  alreadyNear: (km: string, id: string): string => `You are already ${km} km from ${id}, there is no need to move.`,
  moveToHome: "Go back to your home.",
  noHome: "You do not have a registered 'home' position.",
  home: "home",
  findNearbyAgents: "Find the agents near you within a certain radius (in km). Useful to know who is around.",
  radiusKm: (radius: number): string => `Search radius in km (default: ${radius})`,
  nobodyNear: (radius: number): string => `No agent found within ${radius} km.`,
  tooFar: (km: string, limit: string): string =>
    `A distance of ${km} km is too long on foot (limit ${limit} km) and you do not own a vehicle.`,
};

const it: typeof en = {
  keys: {
    error: "errore", note: "nota", place: "luogo", moved: "spostato", mode: "modalità", from: "da", to: "a",
    toward: "verso", newPosition: "nuovaPosizione", radius: "raggio", agents: "agenti", distanceKm: "distanzaKm",
  },
  getMyLocation: "Controlla la tua posizione attuale (coordinate GPS e nome del luogo).",
  noPosition: "La tua posizione non è disponibile.",
  moveToCoordinates: "Spostati in una posizione specifica indicando le coordinate GPS. Puoi anche dare un nome al luogo.",
  latitude: "Latitudine della destinazione",
  longitude: "Longitudine della destinazione",
  label: "Nome del luogo (opzionale, es. 'bar di Marco', 'piazza del paese')",
  invalidCoordinates: "Coordinate non valide.",
  notAllowed: "Spostamento non consentito.",
  moveTowardAgent: "Avvicinati a un altro agente. Puoi specificare a che distanza fermarti (in km).",
  targetAgentId: "ID dell'agente verso cui muoverti",
  stopDistanceKm: "Distanza a cui fermarti (km, default: 0 = stessa posizione)",
  noAgentPosition: (id) => `Posizione dell'agente '${id}' non disponibile.`,
  alreadyNear: (km, id) => `Sei già a ${km} km da ${id}, non serve muoversi.`,
  moveToHome: "Torna a casa tua.",
  noHome: "Non hai una posizione 'casa' registrata.",
  home: "casa",
  findNearbyAgents: "Trova gli agenti vicini a te entro un certo raggio (in km). Utile per sapere chi c'è nelle vicinanze.",
  radiusKm: (radius) => `Raggio di ricerca in km (default: ${radius})`,
  nobodyNear: (radius) => `Nessun agente trovato nel raggio di ${radius} km.`,
  tooFar: (km, limit) =>
    `Distanza di ${km} km troppo lunga a piedi (limite ${limit} km) e non possiedi alcun veicolo.`,
};

export const movementTexts: Record<Locale, typeof en> = { en, it };
