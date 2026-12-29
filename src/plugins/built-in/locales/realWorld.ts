import type { Locale } from "../../../types/LocaleTypes.js";

const en = {
  /** Names of the fields in the results. */
  keys: {
    error: "error", note: "note", temperature: "temperature", feelsLike: "feelsLike", conditions: "conditions",
    precipitation: "precipitation", humidity: "humidity", wind: "wind", area: "area", forecast: "forecast",
    date: "date", rain: "rain", totalRain: "totalRain7Days", now: "now", nextDays: "forecast7Days", summary: "summary",
    news: "news", total: "total", waterLevel: "waterLevel", percentage: "percentage", waterPercentage: "waterPercentage",
    crops: "cropStatus", river: "riverFlow", soil: "soilMoisture", currentTemperature: "currentTemperature",
  },
  checkWeather: "Check the weather forecast of the area. It returns the current temperature, the conditions and the forecast for the next 7 days. Useful to know whether there will be drought, rain or extreme heat.",
  detail: "Level of detail: 'current' (only now), 'forecast' (next days), 'full' (everything)",
  dryWeek: "WARNING: Almost no rain expected in the next 7 days. Risk of drought.",
  littleRain: "Little rain expected. The situation should be watched.",
  enoughRain: "Enough rain expected for the next days.",
  noWeather: (error: string): string => `The weather data could not be obtained: ${error}`,
  readNews: "Reads the latest news from the local feeds. It returns the titles and summaries of the most recent news. Useful for a journalist who wants to inform the community.",
  query: "Specific subject to look for in the news (optional)",
  limit: "Maximum number of news items to return (default 5)",
  noNews: "No news found for this search.",
  observeEnvironment: "Observe the local environment: water level in the well, state of the crops, flow of the river, moisture of the soil. The data is based on the real weather of the area.",
  focus: { water: "water", crops: "crops", river: "river", soil: "soil", all: "all" },
  focusDescription: "What to observe: 'water' (level of the well), 'crops' (state of the plants), 'river', 'soil', 'all'",
  noEnvironment: "The environment cannot be observed at the moment.",
  weather: {
    clear: "clear sky", partlyCloudy: "partly cloudy", fog: "fog", lightRain: "light rain", rain: "rain",
    freezingRain: "freezing rain", snow: "snow", showers: "showers", heavySnow: "heavy snow", storm: "thunderstorm",
    variable: "variable", sunny: "sunny",
  },
  /** From the best to the worst. */
  waterLevels: ["normal", "below average", "low, worrying", "critical, almost dry"],
  cropStates: [
    "good, the crops are growing well",
    "fair, but more water is needed",
    "suffering, the plants show signs of water stress",
    "at risk, without rain the crops will die",
  ],
  riverFlows: [
    "strong, the river is running high",
    "normal",
    "weak, the level has visibly dropped",
    "minimal, the rocks on the bottom can be seen",
  ],
  soilStates: ["moist, the earth is soft", "dry on the surface, moist deeper down", "dry and cracked, the earth is hard"],
};

const it: typeof en = {
  keys: {
    error: "errore", note: "nota", temperature: "temperatura", feelsLike: "percepita", conditions: "condizioni",
    precipitation: "precipitazioni", humidity: "umidità", wind: "vento", area: "zona", forecast: "previsioni",
    date: "data", rain: "pioggia", totalRain: "pioggiaTotale7giorni", now: "attuale", nextDays: "previsioni7giorni", summary: "riepilogo",
    news: "notizie", total: "totale", waterLevel: "livelloAcqua", percentage: "percentuale", waterPercentage: "percentualeAcqua",
    crops: "statoRaccolti", river: "flussoFiume", soil: "umiditàTerreno", currentTemperature: "temperaturaAttuale",
  },
  checkWeather: "Controlla le previsioni meteo della zona. Restituisce temperatura attuale, condizioni e previsioni per i prossimi 7 giorni. Utile per capire se ci sarà siccità, pioggia, caldo estremo.",
  detail: "Livello di dettaglio: 'current' (solo ora), 'forecast' (prossimi giorni), 'full' (tutto)",
  dryWeek: "ATTENZIONE: Quasi nessuna pioggia prevista nei prossimi 7 giorni. Rischio siccità.",
  littleRain: "Pioggia scarsa prevista. Situazione da monitorare.",
  enoughRain: "Pioggia adeguata prevista per i prossimi giorni.",
  noWeather: (error) => `Impossibile ottenere dati meteo: ${error}`,
  readNews: "Legge le ultime notizie dai feed locali. Restituisce i titoli e i riassunti delle notizie più recenti. Utile per un giornalista che vuole informare la comunità.",
  query: "Argomento specifico da cercare nelle notizie (opzionale)",
  limit: "Numero massimo di notizie da restituire (default 5)",
  noNews: "Nessuna notizia trovata per questa ricerca.",
  observeEnvironment: "Osserva le condizioni ambientali locali: livello dell'acqua nel pozzo, stato dei raccolti, flusso del fiume, umidità del terreno. Dati basati sulle condizioni meteo reali della zona.",
  focus: { water: "acqua", crops: "raccolti", river: "fiume", soil: "terreno", all: "tutto" },
  focusDescription: "Cosa osservare: 'acqua' (livello pozzo), 'raccolti' (stato piante), 'fiume', 'terreno', 'tutto'",
  noEnvironment: "Impossibile osservare l'ambiente in questo momento.",
  weather: {
    clear: "cielo sereno", partlyCloudy: "parzialmente nuvoloso", fog: "nebbia", lightRain: "pioggia leggera", rain: "pioggia",
    freezingRain: "pioggia gelata", snow: "neve", showers: "acquazzoni", heavySnow: "neve forte", storm: "temporale",
    variable: "variabile", sunny: "soleggiato",
  },
  waterLevels: ["normale", "sotto la media", "basso, preoccupante", "critico, quasi secco"],
  cropStates: [
    "buono, i raccolti crescono bene",
    "discreto, ma serve più acqua",
    "sofferente, le piante mostrano segni di stress idrico",
    "a rischio, senza pioggia i raccolti moriranno",
  ],
  riverFlows: [
    "forte, il fiume scorre abbondante",
    "normale",
    "debole, il livello è visibilmente calato",
    "minimo, si vedono le rocce del fondo",
  ],
  soilStates: ["umido, la terra è morbida", "asciutto in superficie, umido in profondità", "secco e screpolato, la terra è dura"],
};

export const realWorldTexts: Record<Locale, typeof en> = { en, it };
export type RealWorldTexts = typeof en;
