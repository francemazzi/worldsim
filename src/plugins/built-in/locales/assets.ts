import type { Locale } from "../../../types/LocaleTypes.js";

const en = {
  /** Names of the fields in the results. */
  keys: {
    error: "error", note: "note", name: "name", type: "type", quantity: "quantity", value: "value", condition: "condition",
    description: "description", personal: "personalProperty", family: "family", property: "property",
    community: "community", places: "places", owner: "owner", capacity: "capacity", hours: "openHours",
    present: "present", arrivedAt: "arrivedAt", people: "peoplePresent", left: "left", place: "place", total: "total",
    resource: "resource", used: "used", remaining: "remaining",
  },
  money: (value: number): string => `€${value.toLocaleString("en-US")}`,
  conditions: ["very bad", "poor", "fair", "good", "excellent"],
  nobody: "nobody",
  checkMyAssets: "Check your property, resources, vehicles and objects. It also includes the property of your family and the resources of the community.",
  includeFamily: "Include the property of the family (default: true)",
  includeCommunity: "Include the resources of the community (default: false)",
  checkVenues: "See the places available in the area: bars, shops, offices, parks, churches, gyms. You can filter by type.",
  venueType: "Type of place (optional, without a filter it shows them all)",
  goToVenue: "Go to a place (bar, shop, office, park, etc.). You will see who is already there and you can interact with them.",
  venueId: "ID of the place to go to",
  noVenue: (id: string): string => `Place '${id}' not found.`,
  fullVenue: (name: string, capacity: number): string => `${name} is full (capacity: ${capacity}).`,
  arrived: (name: string, others: number): string =>
    (others > 0
      ? `You arrived at ${name}. There are ${others} people here.`
      : `You arrived at ${name}. The place is empty at the moment.`),
  leaveVenue: "Leave the place where you are now.",
  nowhere: "You are not in any particular place.",
  nowhereHint: "You are not in any particular place. Use 'go_to_venue' to go somewhere.",
  leftVenue: (name: string): string => `You left ${name}.`,
  whoIsHere: "Look at who is in the place where you are. Useful to know who you can interact with.",
  useResource: "Use/consume a resource you own (e.g. water from the well, money, fuel). Give the amount.",
  assetId: "ID of the resource to use",
  amount: "Amount to consume",
  runningOut: (name: string, left: number): string => `Careful: ${name} is running out! Only ${left} left.`,
  usedSome: (name: string, amount: number, left: number): string => `You used ${amount} of ${name}. ${left} left.`,
  noResource: (id: string): string => `Resource '${id}' not found.`,
  notConsumable: (name: string): string => `'${name}' is not a consumable resource.`,
  notEnough: (name: string, available: number, wanted: number): string =>
    `You do not have enough ${name}. Available: ${available}, requested: ${wanted}.`,
};

const it: typeof en = {
  keys: {
    error: "errore", note: "nota", name: "nome", type: "tipo", quantity: "quantità", value: "valore", condition: "condizione",
    description: "descrizione", personal: "proprietàPersonali", family: "famiglia", property: "beni",
    community: "comunitarie", places: "luoghi", owner: "proprietario", capacity: "capienza", hours: "orario",
    present: "presenti", arrivedAt: "arrivatoA", people: "personePresenti", left: "uscitoDa", place: "luogo", total: "totale",
    resource: "risorsa", used: "consumato", remaining: "rimanente",
  },
  money: (value) => `€${value.toLocaleString("it-IT")}`,
  conditions: ["pessima", "scarsa", "discreta", "buona", "ottima"],
  nobody: "nessuno",
  checkMyAssets: "Controlla le tue proprietà, risorse, veicoli e oggetti. Include anche i beni della tua famiglia e le risorse della comunità.",
  includeFamily: "Includere i beni della famiglia (default: true)",
  includeCommunity: "Includere le risorse della comunità (default: false)",
  checkVenues: "Vedi i luoghi disponibili nella zona: bar, negozi, uffici, parchi, chiese, palestre. Puoi filtrare per tipo.",
  venueType: "Tipo di luogo (opzionale, senza filtro mostra tutti)",
  goToVenue: "Vai in un luogo (bar, negozio, ufficio, parco, etc.). Vedrai chi è già presente e potrai interagire con loro.",
  venueId: "ID del luogo dove andare",
  noVenue: (id) => `Luogo '${id}' non trovato.`,
  fullVenue: (name, capacity) => `${name} è pieno (capienza: ${capacity}).`,
  arrived: (name, others) =>
    (others > 0
      ? `Sei arrivato a ${name}. Ci sono ${others} persone qui.`
      : `Sei arrivato a ${name}. Il posto è vuoto al momento.`),
  leaveVenue: "Esci dal luogo in cui ti trovi attualmente.",
  nowhere: "Non sei in nessun luogo particolare.",
  nowhereHint: "Non sei in nessun luogo particolare. Usa 'go_to_venue' per andare da qualche parte.",
  leftVenue: (name) => `Hai lasciato ${name}.`,
  whoIsHere: "Guarda chi è presente nel luogo in cui ti trovi. Utile per sapere con chi puoi interagire.",
  useResource: "Usa/consuma una risorsa che possiedi (es. acqua dal pozzo, soldi, carburante). Specifica la quantità.",
  assetId: "ID della risorsa da usare",
  amount: "Quantità da consumare",
  runningOut: (name, left) => `Attenzione: ${name} sta finendo! Rimane solo ${left}.`,
  usedSome: (name, amount, left) => `Hai usato ${amount} di ${name}. Ne rimangono ${left}.`,
  noResource: (id) => `Risorsa '${id}' non trovata.`,
  notConsumable: (name) => `'${name}' non è una risorsa consumabile.`,
  notEnough: (name, available, wanted) =>
    `Non hai abbastanza ${name}. Disponibile: ${available}, richiesto: ${wanted}.`,
};

export const assetTexts: Record<Locale, typeof en> = { en, it };
