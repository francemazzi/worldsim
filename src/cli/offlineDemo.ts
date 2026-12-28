import { compileScenarioFile } from "../scenario/compileScenario.js";
import { createScenario } from "../scenario/createScenario.js";
import type { AgentMessage } from "../types/AgentTypes.js";
import type { ScenarioPlan } from "../types/ScenarioTypes.js";

const USUAL = 200;
const ALLOWED = 50;
const NEWS = `${ALLOWED} litres`;

export interface OfflineDemoRow {
  name: string;
  place: string;
  /** Where the news came from: the notice, a person, or nobody. */
  toldBy: string | undefined;
  toldAtTick: number | undefined;
  before: string | undefined;
  after: string | undefined;
}

export interface OfflineDemoResult {
  announcement: string;
  atTick: number;
  recipients: string[];
  rows: OfflineDemoRow[];
}

/**
 * Stands in for a model. It knows nothing about the world except the prompt it is given, so a
 * decision changes only if the engine has really brought the news to that person.
 */
function scriptedReply(messages: AgentMessage[], spreadsNews: boolean, alreadySpread: boolean) {
  const informed = messages.some(({ content }) => content.includes(NEWS));
  const litres = informed ? ALLOWED : USUAL;
  if (informed && spreadsNews && !alreadySpread) {
    return { actionType: "speak", content: `Have you heard? The well is low, so I draw ${NEWS} from today.`, litres };
  }
  return { actionType: "interact", content: `I draw ${litres} litres from the well.`, litres };
}

/** Runs the village with scripted people and reports who learnt the news and what they decided. */
export async function simulateOfflineDemo(plan: ScenarioPlan): Promise<OfflineDemoResult> {
  const nameOf = new Map(plan.agents.map(({ id, name }) => [id, name]));
  const told = new Map<string, { by: string; tick: number }>();
  const decisions = new Map<string, { tick: number; litres: number }[]>();
  const spread = new Set<string>();
  const notice = { announcement: "", atTick: 0, recipients: [] as string[] };

  const { engine } = createScenario(
    // Each person gets a model of their own, so that the script knows who is asking.
    { ...plan, agents: plan.agents.map((agent) => ({ ...agent, llm: { model: agent.id } })) },
    { baseURL: "http://offline.invalid", apiKey: "none", model: "scripted" },
    {
      log: false,
      adapterFactory: ({ model: id }) => {
        const chat = async (messages: AgentMessage[]) => {
          const { litres, ...reply } = scriptedReply(messages, id === "bruno", spread.has(id));
          if (reply.actionType === "speak") spread.add(id);
          const own = decisions.get(id) ?? [];
          own.push({ tick: engine.getContext().tickCount, litres });
          decisions.set(id, own);
          return { content: JSON.stringify(reply) };
        };
        return { chat, chatWithTools: chat };
      },
    },
  );
  engine.use({
    name: "offline-demo-trace",
    version: "1.0.0",
    async onInterventionApplied({ publicEvent, tick }) {
      if (!publicEvent) return;
      Object.assign(notice, { announcement: publicEvent.text, atTick: tick });
      notice.recipients = publicEvent.recipients.map((id) => nameOf.get(id) ?? id);
    },
    async onPerceptDelivered(agentId, percepts, { tickCount }) {
      for (const { stimulus } of percepts) {
        if (told.has(agentId) || !JSON.stringify(stimulus.payload).includes(NEWS)) continue;
        told.set(agentId, { by: nameOf.get(stimulus.source.id) ?? "the notice", tick: tickCount });
      }
      return percepts;
    },
  });
  await engine.start();

  const amount = (litres: number | undefined) => (litres === undefined ? undefined : `${litres} litres`);
  return {
    ...notice,
    rows: plan.agents.map(({ id, name, profile }) => {
      const own = decisions.get(id) ?? [];
      return {
        name,
        place: profile?.location?.current?.label ?? "",
        toldBy: told.get(id)?.by,
        toldAtTick: told.get(id)?.tick,
        before: amount(own.filter(({ tick }) => tick < notice.atTick).at(-1)?.litres),
        after: amount(own.at(-1)?.litres),
      };
    }),
  };
}

export function formatOfflineDemo({ announcement, atTick, recipients, rows }: OfflineDemoResult): string {
  const table = [
    ["", "Before", "After", "Learnt it from", "Where they are"],
    ...rows.map((row) => [
      row.name,
      row.before ?? "-",
      row.after ?? "-",
      row.toldBy ? `${row.toldBy}, tick ${row.toldAtTick}` : "nobody",
      row.place,
    ]),
  ];
  const widths = table[0]!.map((_, column) => Math.max(...table.map((cells) => cells[column]!.length)));
  const changed = rows.filter(({ before, after }) => before !== after).map(({ name }) => name);
  return [
    `  Tick ${atTick}. ${announcement}`,
    `  Heard by: ${recipients.join(", ") || "nobody"}`,
    "",
    ...table.map((cells) => `  ${cells.map((cell, i) => cell.padEnd(widths[i]!)).join("  ")}`.trimEnd()),
    "",
    `  Changed their decision: ${changed.join(", ") || "nobody"}`,
  ].join("\n");
}

export async function runOfflineDemo(scenarioPath: string): Promise<void> {
  const plan = compileScenarioFile(scenarioPath);
  console.log(`\n  ${plan.name}: ${plan.agents.length} people, ${plan.maxTicks} ticks`);
  console.log("  Replies are scripted. The engine decides who hears what, as with a real model.\n");
  console.log(`${formatOfflineDemo(await simulateOfflineDemo(plan))}\n`);
}
