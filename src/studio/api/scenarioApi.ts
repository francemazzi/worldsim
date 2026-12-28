import type { StudioRouter } from "../StudioRouter.js";
import { json, readBody } from "../StudioRouter.js";
import { compileScenario, ScenarioError } from "../../scenario/compileScenario.js";
import type { ScenarioConfig, ScenarioPlan } from "../../types/ScenarioTypes.js";
import { CallerScenarioError, checkCallerScenario } from "../callerScenario.js";
import type { LLMConfig } from "../../types/WorldTypes.js";
import { hasLlmApiKey, resolveLlmEnv } from "../../llm/resolveLlmEnv.js";

export interface ScenarioPreset {
  id: string;
  name: string;
  description: string;
  agentCount: number;
  maxTicks: number;
  scenario: ScenarioConfig;
  /** Folder that the paths of the scenario start from. Default: the working directory. */
  baseDir?: string | undefined;
}

export function registerScenarioApi(
  router: StudioRouter,
  getPresets: () => ScenarioPreset[],
  onStartScenario: (plan: ScenarioPlan, llmConfig: LLMConfig) => Promise<{ started: boolean; error?: string; worldId?: string; runId?: string }>,
): void {
  router.get("/api/scenarios", async (_req, res) => {
    const presets = getPresets();
    json(res, {
      presets: presets.map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        agentCount: p.agentCount,
        maxTicks: p.maxTicks,
      })),
      hasApiKey: hasLlmApiKey(),
    });
  });

  router.post("/api/scenario/start", async (req, res) => {
    try {
      const body = (await readBody(req) ?? {}) as {
        presetId?: string;
        scenario?: unknown;
        llm?: Partial<LLMConfig>;
      };

      // The host's key goes only where the host decided: a caller who wants another provider,
      // model or header brings their own key.
      if (body.llm && !(typeof body.llm.apiKey === "string" && body.llm.apiKey.length > 0)) {
        throw new CallerScenarioError("llm settings require llm.apiKey. Leave llm out to use the host's provider.");
      }

      const llmConfig = resolveLlmEnv(body.llm);
      if (!llmConfig) {
        json(res, {
          started: false,
          error: "No API key provided. Set OPENAI_API_KEY or OPENROUTER_API_KEY, or pass llm.apiKey.",
        }, 400);
        return;
      }

      let plan: ScenarioPlan;

      if (body.presetId) {
        const preset = getPresets().find((p) => p.id === body.presetId);
        if (!preset) {
          json(res, { started: false, error: `Preset '${body.presetId}' not found.` }, 404);
          return;
        }
        plan = compileScenario(preset.scenario, { baseDir: preset.baseDir });
      } else if (body.scenario) {
        plan = compileScenario(await checkCallerScenario(body.scenario));
      } else {
        json(res, { started: false, error: "Provide either presetId or scenario." }, 400);
        return;
      }

      const result = await onStartScenario(plan, llmConfig);
      json(res, result, result.started ? 200 : 500);
    } catch (err) {
      json(res, { started: false, error: (err as Error).message }, err instanceof CallerScenarioError || err instanceof ScenarioError ? 400 : 500);
    }
  });
}
