import { compileScenarioFile } from "../scenario/compileScenario.js";
import { createScenario } from "../scenario/createScenario.js";
import type { AgentMessage } from "../types/AgentTypes.js";
import type { ScenarioPlan } from "../types/ScenarioTypes.js";

/** What the scripted people of a demo say and decide. */
export interface OfflineScript {
  /** Folder of the scenario in `examples/`. */
  scenario: string;
  /** Title of the table. */
  decision: string;
  /** Words of the announcement that show that a person has the news. */
  news: string;
  /** What each person decides without the news, and with it. */
  before: string;
  after: string;
  /** Who passes the news on, once, and how. It must contain `news`. */
  teller: string;
  tells: string;
  acts: (decision: string) => string;
}

export const OFFICE: OfflineScript = {
  scenario: "office-launch",
  decision: "The launch day each person works towards",
  news: "on Wednesday",
  before: "Friday",
  after: "Wednesday",
  teller: "omar",
  tells: "Have you heard? We go live on Wednesday, so I release two days earlier.",
  acts: (day) => `I plan my work for ${day}.`,
};

export const VILLAGE: OfflineScript = {
  scenario: "village-well",
  decision: "The water each person draws from the well",
  news: "50 litres",
  before: "200 litres",
  after: "50 litres",
  teller: "bruno",
  tells: "Have you heard? The well is low, so I draw 50 litres from today.",
  acts: (litres) => `I draw ${litres} from the well.`,
};

export interface OfflineDemoRow {
  name: string;
  place: string;
  /** Where the news came from: the announcement, a person, or nobody. */
  toldBy: string | undefined;
  toldAtTick: number | undefined;
  before: string | undefined;
  after: string | undefined;
}

export interface OfflineDemoResult {
  decision: string;
  announcement: string;
  atTick: number;
  recipients: string[];
  rows: OfflineDemoRow[];
}

/**
 * Stands in for a model. It knows nothing about the world except the prompt it is given, so a
 * decision changes only if the engine has really brought the news to that person.
 */
function scriptedReply(script: OfflineScript, messages: AgentMessage[], canTell: boolean) {
  // What a person hears leaves the prompt after a few ticks. What they said about it stays in their memory.
  const signs = [script.news, script.acts(script.after)];
  const informed = messages.some(({ content }) => signs.some((sign) => content.includes(sign)));
  const decision = informed ? script.after : script.before;
  if (informed && canTell) return { actionType: "speak", content: script.tells, decision };
  return { actionType: "interact", content: script.acts(decision), decision };
}

/** Runs a scenario with scripted people and reports who learnt the news and what they decided. */
export async function simulateOfflineDemo(plan: ScenarioPlan, script: OfflineScript): Promise<OfflineDemoResult> {
  const nameOf = new Map(plan.agents.map(({ id, name }) => [id, name]));
  const told = new Map<string, { by: string; tick: number }>();
  const decisions = new Map<string, { tick: number; decision: string }[]>();
  let passedOn = false;
  const notice = { announcement: "", atTick: 0, recipients: [] as string[] };

  const { engine } = createScenario(
    // Each person gets a model of their own, so that the script knows who is asking.
    { ...plan, tickIntervalMs: 0, agents: plan.agents.map((agent) => ({ ...agent, llm: { model: agent.id } })) },
    { baseURL: "http://offline.invalid", apiKey: "none", model: "scripted" },
    {
      log: false,
      adapterFactory: ({ model: id }) => {
        const chat = async (messages: AgentMessage[]) => {
          const { decision, ...reply } = scriptedReply(script, messages, id === script.teller && !passedOn);
          if (reply.actionType === "speak") passedOn = true;
          const own = decisions.get(id) ?? [];
          own.push({ tick: engine.getContext().tickCount, decision });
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
        if (told.has(agentId) || !JSON.stringify(stimulus.payload).includes(script.news)) continue;
        told.set(agentId, { by: nameOf.get(stimulus.source.id) ?? "the announcement", tick: tickCount });
      }
      return percepts;
    },
  });
  await engine.start();

  return {
    decision: script.decision,
    ...notice,
    rows: plan.agents.map(({ id, name, profile }) => {
      const own = decisions.get(id) ?? [];
      return {
        name,
        place: profile?.location?.current?.label ?? "",
        toldBy: told.get(id)?.by,
        toldAtTick: told.get(id)?.tick,
        before: own.filter(({ tick }) => tick < notice.atTick).at(-1)?.decision,
        after: own.at(-1)?.decision,
      };
    }),
  };
}

export function formatOfflineDemo({ decision, announcement, atTick, recipients, rows }: OfflineDemoResult): string {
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
    `  ${decision}:`,
    "",
    ...table.map((cells) => `  ${cells.map((cell, i) => cell.padEnd(widths[i]!)).join("  ")}`.trimEnd()),
    "",
    `  Changed their decision: ${changed.join(", ") || "nobody"}`,
  ].join("\n");
}

export async function runOfflineDemo(scenarioPath: string, script: OfflineScript): Promise<void> {
  const plan = compileScenarioFile(scenarioPath);
  console.log(`\n  ${plan.name}: ${plan.agents.length} people, ${plan.maxTicks} ticks`);
  console.log("  Replies are scripted. The engine decides who hears what, as with a real model.\n");
  console.log(`${formatOfflineDemo(await simulateOfflineDemo(plan, script))}\n`);
}
