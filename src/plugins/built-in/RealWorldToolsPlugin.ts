import { readFile } from "node:fs/promises";
import { worldNow } from "../../engine/worldScope.js";
import type { WorldSimPlugin, AgentTool } from "../../types/PluginTypes.js";
import type { WorldContext } from "../../types/WorldTypes.js";
import { DEFAULT_LOCALE, perLocale } from "../../prompts/locale.js";
import type { Locale } from "../../types/LocaleTypes.js";
import { realWorldTexts, type RealWorldTexts } from "./locales/realWorld.js";

/* ------------------------------------------------------------------ */
/*  Configuration                                                      */
/* ------------------------------------------------------------------ */

export interface WeatherDataSource {
  provider: "open-meteo";
  latitude: number;
  longitude: number;
  description?: string;
  /**
   * A file with an answer of Open-Meteo, used instead of the network. It needs `current` and `daily`
   * with the variables this plugin asks for.
   */
  recording?: string | undefined;
}

export interface NewsDataSource {
  provider: "rss";
  feeds: string[];
}

export interface EnvironmentDataSource {
  waterLevel?: "derived-from-weather" | "static";
  cropStatus?: "derived-from-weather" | "static";
}

export interface RealWorldDataSources {
  weather?: WeatherDataSource | undefined;
  news?: NewsDataSource | undefined;
  environment?: EnvironmentDataSource | undefined;
}

export interface RealWorldToolsOptions {
  dataSources?: RealWorldDataSources | undefined;
  /** Fetch the weather even when there is a recording. Default: false. */
  live?: boolean | undefined;
}

/* ------------------------------------------------------------------ */
/*  Weather cache                                                      */
/* ------------------------------------------------------------------ */

type Sky = keyof RealWorldTexts["weather"];

interface WeatherData {
  temperature: number;
  apparentTemperature: number;
  precipitationMm: number;
  humidity: number;
  windSpeed: number;
  sky: Sky;
  forecastDays: { date: string; maxTemp: number; minTemp: number; precipMm: number }[];
  fetchedAt: number;
}

const weatherCache = new Map<string, WeatherData>();
const WEATHER_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

function skyOf(code: number): Sky {
  if (code === 0) return "clear";
  if (code <= 3) return "partlyCloudy";
  if (code <= 48) return "fog";
  if (code <= 55) return "lightRain";
  if (code <= 65) return "rain";
  if (code <= 67) return "freezingRain";
  if (code <= 77) return "snow";
  if (code <= 82) return "showers";
  if (code <= 86) return "heavySnow";
  if (code >= 95) return "storm";
  return "variable";
}

async function fetchWeather(source: WeatherDataSource): Promise<WeatherData> {
  if (source.recording) return parseWeather(JSON.parse(await readFile(source.recording, "utf8")));

  const url = `https://api.open-meteo.com/v1/forecast?latitude=${source.latitude}&longitude=${source.longitude}&current=temperature_2m,apparent_temperature,precipitation,relative_humidity_2m,wind_speed_10m,weather_code&daily=temperature_2m_max,temperature_2m_min,precipitation_sum&timezone=auto&forecast_days=7`;

  const cached = weatherCache.get(url);
  if (cached && Date.now() - cached.fetchedAt < WEATHER_CACHE_TTL_MS) return cached;

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Open-Meteo API error: ${res.status}`);
  }

  const weather = parseWeather(await res.json());
  weatherCache.set(url, weather);
  return weather;
}

function parseWeather(answer: unknown): WeatherData {
  const data = answer as {
    current: {
      temperature_2m: number;
      apparent_temperature: number;
      precipitation: number;
      relative_humidity_2m: number;
      wind_speed_10m: number;
      weather_code: number;
    };
    daily: {
      time: string[];
      temperature_2m_max: number[];
      temperature_2m_min: number[];
      precipitation_sum: number[];
    };
  };

  const forecastDays = data.daily.time.map((date, i) => ({
    date,
    maxTemp: data.daily.temperature_2m_max[i] ?? 0,
    minTemp: data.daily.temperature_2m_min[i] ?? 0,
    precipMm: data.daily.precipitation_sum[i] ?? 0,
  }));

  return {
    temperature: data.current.temperature_2m,
    apparentTemperature: data.current.apparent_temperature,
    precipitationMm: data.current.precipitation,
    humidity: data.current.relative_humidity_2m,
    windSpeed: data.current.wind_speed_10m,
    sky: skyOf(data.current.weather_code),
    forecastDays,
    fetchedAt: Date.now(),
  };
}

/* ------------------------------------------------------------------ */
/*  Environment derived from weather                                   */
/* ------------------------------------------------------------------ */

function deriveEnvironment(weather: WeatherData, t: RealWorldTexts): {
  waterLevel: string;
  waterLevelPercent: number;
  cropStatus: string;
  riverFlow: string;
  soilMoisture: string;
} {
  const totalPrecip7d = weather.forecastDays.reduce((s, d) => s + d.precipMm, 0);
  const avgTemp = weather.forecastDays.reduce((s, d) => s + d.maxTemp, 0) / weather.forecastDays.length;

  // Water level: less rain + higher temps = lower water
  let waterPercent = Math.max(5, Math.min(100, 40 + totalPrecip7d * 3 - Math.max(0, avgTemp - 25) * 5));
  waterPercent = Math.round(waterPercent);

  const waterLevel = t.waterLevels[waterPercent > 70 ? 0 : waterPercent > 40 ? 1 : waterPercent > 20 ? 2 : 3]!;
  const cropStatus = t.cropStates[totalPrecip7d > 20 && avgTemp < 35 ? 0 : totalPrecip7d > 5 ? 1 : avgTemp > 30 ? 2 : 3]!;
  const riverFlow = t.riverFlows[totalPrecip7d > 30 ? 0 : totalPrecip7d > 10 ? 1 : totalPrecip7d > 2 ? 2 : 3]!;
  const soilMoisture = t.soilStates[totalPrecip7d > 15 && avgTemp < 30 ? 0 : totalPrecip7d > 5 ? 1 : 2]!;

  return { waterLevel, waterLevelPercent: waterPercent, cropStatus, riverFlow, soilMoisture };
}

/* ------------------------------------------------------------------ */
/*  Tools                                                              */
/* ------------------------------------------------------------------ */

function buildTools(options: RealWorldToolsOptions, locale: Locale): AgentTool[] {
  const t = realWorldTexts[locale];
  const { keys: k } = t;
  const tools: AgentTool[] = [];
  const { weather, ...others } = options.dataSources ?? {};
  const dataSources: RealWorldDataSources = {
    ...others,
    weather: weather && options.live ? { ...weather, recording: undefined } : weather,
  };
  const weatherEffect = dataSources.weather?.recording ? "read" : "external";

  // ── check_weather ──────────────────────────────────────────────
  if (dataSources.weather) {
    const weatherSource = dataSources.weather;
    tools.push({
      name: "check_weather",
      effect: weatherEffect,
      readOnly: true,
      description: t.checkWeather,
      inputSchema: {
        type: "object",
        properties: {
          detail: {
            type: "string",
            enum: ["current", "forecast", "full"],
            description: t.detail,
          },
        },
        required: [],
      },
      async execute(input: unknown, _ctx: WorldContext) {
        const { detail } = input as { detail?: string };
        try {
          const weather = await fetchWeather(weatherSource);

          if (detail === "current") {
            return {
              [k.temperature]: `${weather.temperature}°C`,
              [k.feelsLike]: `${weather.apparentTemperature}°C`,
              [k.conditions]: t.weather[weather.sky],
              [k.precipitation]: `${weather.precipitationMm}mm`,
              [k.humidity]: `${weather.humidity}%`,
              [k.wind]: `${weather.windSpeed}km/h`,
              [k.area]: weatherSource.description ?? `${weatherSource.latitude}, ${weatherSource.longitude}`,
            };
          }

          if (detail === "forecast") {
            return {
              [k.forecast]: weather.forecastDays.map((d) => ({
                [k.date]: d.date,
                max: `${d.maxTemp}°C`,
                min: `${d.minTemp}°C`,
                [k.rain]: `${d.precipMm}mm`,
              })),
              [k.totalRain]: `${weather.forecastDays.reduce((s, d) => s + d.precipMm, 0).toFixed(1)}mm`,
            };
          }

          // full
          const totalPrecip = weather.forecastDays.reduce((s, d) => s + d.precipMm, 0);
          return {
            [k.now]: {
              [k.temperature]: `${weather.temperature}°C`,
              [k.conditions]: t.weather[weather.sky],
              [k.precipitation]: `${weather.precipitationMm}mm`,
              [k.humidity]: `${weather.humidity}%`,
            },
            [k.nextDays]: weather.forecastDays.map((d) => ({
              [k.date]: d.date,
              max: `${d.maxTemp}°C`,
              min: `${d.minTemp}°C`,
              [k.rain]: `${d.precipMm}mm`,
            })),
            [k.summary]: totalPrecip < 5
              ? t.dryWeek
              : totalPrecip < 15
                ? t.littleRain
                : t.enoughRain,
          };
        } catch (err) {
          return { [k.error]: t.noWeather((err as Error).message) };
        }
      },
    });
  }

  // ── read_news ──────────────────────────────────────────────────
  if (dataSources.news) {
    const newsSource = dataSources.news;
    tools.push({
      name: "read_news",
      effect: "external",
      readOnly: true,
      description: t.readNews,
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: t.query,
          },
          limit: {
            type: "number",
            description: t.limit,
          },
        },
        required: [],
      },
      async execute(input: unknown, _ctx: WorldContext) {
        const { query, limit } = input as { query?: string; limit?: number };
        const maxItems = limit ?? 5;

        const allItems: { title: string; description: string; source: string }[] = [];

        for (const feedUrl of newsSource.feeds) {
          try {
            const res = await fetch(feedUrl);
            if (!res.ok) continue;
            const text = await res.text();

            // Simple RSS XML parsing (no external dependency)
            const items = text.match(/<item>([\s\S]*?)<\/item>/g) ?? [];
            for (const item of items.slice(0, maxItems)) {
              const title = item.match(/<title><!\[CDATA\[(.*?)\]\]>|<title>(.*?)<\/title>/)?.[1] ?? item.match(/<title>(.*?)<\/title>/)?.[1] ?? "";
              const desc = item.match(/<description><!\[CDATA\[(.*?)\]\]>|<description>(.*?)<\/description>/)?.[1] ?? item.match(/<description>(.*?)<\/description>/)?.[1] ?? "";
              allItems.push({
                title: title.replace(/<[^>]*>/g, "").trim(),
                description: desc.replace(/<[^>]*>/g, "").trim().slice(0, 200),
                source: feedUrl,
              });
            }
          } catch {
            // Skip failed feeds
          }
        }

        let filtered = allItems;
        if (query) {
          const q = query.toLowerCase();
          filtered = allItems.filter(
            (item) => item.title.toLowerCase().includes(q) || item.description.toLowerCase().includes(q),
          );
        }

        return {
          [k.news]: filtered.slice(0, maxItems),
          [k.total]: filtered.length,
          [k.note]: filtered.length === 0 ? t.noNews : undefined,
        };
      },
    });
  }

  // ── observe_environment ────────────────────────────────────────
  if (dataSources.weather || dataSources.environment) {
    const weatherSource = dataSources.weather;
    tools.push({
      name: "observe_environment",
      effect: weatherEffect,
      readOnly: true,
      description: t.observeEnvironment,
      inputSchema: {
        type: "object",
        properties: {
          focus: {
            type: "string",
            enum: Object.values(t.focus),
            description: t.focusDescription,
          },
        },
        required: [],
      },
      async execute(input: unknown, _ctx: WorldContext) {
        const { focus } = input as { focus?: string };

        let weather: WeatherData;
        try {
          if (weatherSource) {
            weather = await fetchWeather(weatherSource);
          } else {
            // Fallback: simulate average conditions
            weather = {
              temperature: 28,
              apparentTemperature: 30,
              precipitationMm: 0,
              humidity: 45,
              windSpeed: 10,
              sky: "sunny",
              forecastDays: Array.from({ length: 7 }, (_, i) => ({
                date: new Date(worldNow().getTime() + i * 86400000).toISOString().slice(0, 10),
                maxTemp: 32,
                minTemp: 18,
                precipMm: 0,
              })),
              fetchedAt: Date.now(),
            };
          }
        } catch {
          return { [k.error]: t.noEnvironment };
        }

        const env = deriveEnvironment(weather, t);

        if (focus === t.focus.water) {
          return { [k.waterLevel]: env.waterLevel, [k.percentage]: `${env.waterLevelPercent}%` };
        }
        if (focus === t.focus.crops) {
          return { [k.crops]: env.cropStatus };
        }
        if (focus === t.focus.river) {
          return { [k.river]: env.riverFlow };
        }
        if (focus === t.focus.soil) {
          return { [k.soil]: env.soilMoisture };
        }

        return {
          [k.waterLevel]: env.waterLevel,
          [k.waterPercentage]: `${env.waterLevelPercent}%`,
          [k.crops]: env.cropStatus,
          [k.river]: env.riverFlow,
          [k.soil]: env.soilMoisture,
          [k.currentTemperature]: `${weather.temperature}°C`,
          [k.conditions]: t.weather[weather.sky],
        };
      },
    });
  }

  return tools;
}

/* ------------------------------------------------------------------ */
/*  Plugin                                                             */
/* ------------------------------------------------------------------ */

export class RealWorldToolsPlugin implements WorldSimPlugin {
  readonly name = "real-world-tools";
  readonly version = "1.0.0";
  readonly parallel = true;

  /** The tools in the language of the world. */
  readonly toolsIn: (locale: Locale) => AgentTool[];

  constructor(options: RealWorldToolsOptions = {}) {
    this.toolsIn = perLocale((locale) => buildTools(options, locale));
  }

  get tools(): AgentTool[] {
    return this.toolsIn(DEFAULT_LOCALE);
  }
}
