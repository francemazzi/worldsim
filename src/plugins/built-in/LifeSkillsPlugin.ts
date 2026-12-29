import { worldRandom } from "../../engine/worldScope.js";
import type { WorldSimPlugin, AgentTool } from "../../types/PluginTypes.js";
import type { WorldContext } from "../../types/WorldTypes.js";
import { DEFAULT_LOCALE, perLocale } from "../../prompts/locale.js";
import type { Locale } from "../../types/LocaleTypes.js";
import { lifeSkillTexts, type LifeSkillTexts } from "./locales/lifeSkills.js";

export type SkillCategory =
  | "movement"
  | "social"
  | "physical"
  | "farming"
  | "technology"
  | "spiritual"
  | "academic"
  | "cooking"
  | "crafting";

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function pick<T>(...items: T[]): T {
  return items[Math.floor(worldRandom() * items.length)] as T;
}

function randInt(min: number, max: number): number {
  return Math.floor(worldRandom() * (max - min + 1)) + min;
}

function randFloat(min: number, max: number, decimals = 1): number {
  const v = worldRandom() * (max - min) + min;
  const f = 10 ** decimals;
  return Math.round(v * f) / f;
}

/* ------------------------------------------------------------------ */
/*  movement                                                           */
/* ------------------------------------------------------------------ */

const movementTools = (t: LifeSkillTexts): AgentTool[] => [
  {
    name: "walk_to",
    effect: "simulated-write",
    description: t.tools.walk_to.does,
    inputSchema: {
      type: "object",
      properties: {
        destination: { type: "string", description: t.tools.walk_to.destination },
      },
      required: ["destination"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { destination } = input as { destination: string };
      return {
        arrived: true,
        location: destination,
        energyCost: 10,
        observation: pick(...t.walks),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "look_around",
    effect: "read",
    description: t.tools.look_around.does,
    inputSchema: {
      type: "object",
      properties: {
        focus: {
          type: "string",
          description: t.tools.look_around.focus,
        },
      },
      required: [],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { focus } = input as { focus?: string };
      const details = t.surroundings.slice(0, randInt(2, 4));
      const description = focus
        ? t.lookedAt(focus)
        : t.lookedAround;
      return {
        description,
        details,
        tick: ctx.tickCount,
      };
    },
  },
];

/* ------------------------------------------------------------------ */
/*  social                                                             */
/* ------------------------------------------------------------------ */

const socialTools = (t: LifeSkillTexts): AgentTool[] => [
  {
    name: "greet",
    effect: "simulated-write",
    description: t.tools.greet.does,
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: t.tools.greet.target },
        style: {
          type: "string",
          enum: ["formal", "casual", "warm"],
          description: t.tools.greet.style,
        },
      },
      required: ["target"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { target, style } = input as {
        target: string;
        style?: "formal" | "casual" | "warm";
      };
      const s = style ?? "casual";
      return {
        message: t.greetings[s](target),
        socialEffect: "+trust",
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "argue",
    effect: "simulated-write",
    description: t.tools.argue.does,
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: t.tools.argue.target },
        topic: { type: "string", description: t.tools.argue.topic },
        position: { type: "string", description: t.tools.argue.position },
      },
      required: ["target", "topic", "position"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { target, topic, position } = input as {
        target: string;
        topic: string;
        position: string;
      };
      const intensity = pick("mild", "heated") as "mild" | "heated";
      const effects =
        intensity === "heated"
          ? "-trust, +tension"
          : t.mildArgument;
      return {
        argument: t.argued(target, topic, position),
        intensity,
        socialEffect: effects,
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "compliment",
    effect: "simulated-write",
    description: t.tools.compliment.does,
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: t.tools.compliment.target,
        },
        subject: {
          type: "string",
          description: t.tools.compliment.subject,
        },
      },
      required: ["target", "subject"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { target, subject } = input as {
        target: string;
        subject: string;
      };
      return {
        message: t.complimented(target, subject),
        socialEffect: "+affinity",
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "insult",
    effect: "simulated-write",
    description: t.tools.insult.does,
    inputSchema: {
      type: "object",
      properties: {
        target: { type: "string", description: t.tools.insult.target },
        subject: { type: "string", description: t.tools.insult.subject },
        severity: {
          type: "string",
          enum: ["mild", "harsh"],
          description: t.tools.insult.severity,
        },
      },
      required: ["target", "subject", "severity"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { target, subject, severity } = input as {
        target: string;
        subject: string;
        severity: "mild" | "harsh";
      };
      const risk = severity === "harsh" ? t.highRisk : t.moderateRisk;
      const effect =
        severity === "harsh"
          ? "-trust, -affinity, +hostility"
          : "-affinity, +tension";
      return {
        message: t.insulted(target, subject),
        socialEffect: effect,
        risk,
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "ask_question",
    effect: "simulated-write",
    description: t.tools.ask_question.does,
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: t.tools.ask_question.target,
        },
        question: { type: "string", description: t.tools.ask_question.question },
      },
      required: ["target", "question"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { target, question } = input as {
        target: string;
        question: string;
      };
      return {
        question: t.asked(target, question),
        expectsResponse: true,
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "tell_story",
    effect: "simulated-write",
    description: t.tools.tell_story.does,
    inputSchema: {
      type: "object",
      properties: {
        topic: { type: "string", description: t.tools.tell_story.topic },
        audience: {
          type: "string",
          description: t.tools.tell_story.audience,
        },
      },
      required: ["topic"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { topic, audience } = input as {
        topic: string;
        audience?: string;
      };
      return {
        story: `${t.toldStory(topic, audience)} ${pick(...t.storyReactions)}`,
        socialEffect: "+group_cohesion",
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "gossip",
    effect: "simulated-write",
    description: t.tools.gossip.does,
    inputSchema: {
      type: "object",
      properties: {
        about: {
          type: "string",
          description: t.tools.gossip.about,
        },
        content: {
          type: "string",
          description: t.tools.gossip.content,
        },
        target: {
          type: "string",
          description: t.tools.gossip.target,
        },
      },
      required: ["about", "content"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { about, content, target } = input as {
        about: string;
        content: string;
        target?: string;
      };
      const spreadRisk = pick(...t.gossipRisks);
      return {
        rumor: t.gossiped(about, content, target),
        socialEffect: "+intrigue, -trust_with_subject",
        risk: spreadRisk,
        tick: ctx.tickCount,
      };
    },
  },
];

/* ------------------------------------------------------------------ */
/*  physical                                                           */
/* ------------------------------------------------------------------ */

const physicalTools = (t: LifeSkillTexts): AgentTool[] => [
  {
    name: "eat",
    effect: "simulated-write",
    description: t.tools.eat.does,
    inputSchema: {
      type: "object",
      properties: {
        food: { type: "string", description: t.tools.eat.food },
      },
      required: ["food"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { food } = input as { food: string };
      const energyRestored = randInt(15, 30);
      return {
        energyRestored,
        satisfaction: pick(...t.meals),
        food,
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "sleep",
    effect: "simulated-write",
    description: t.tools.sleep.does,
    inputSchema: {
      type: "object",
      properties: {
        hours: { type: "number", description: t.tools.sleep.hours },
      },
      required: ["hours"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { hours } = input as { hours: number };
      const h = Math.max(1, Math.min(hours, 12));
      return {
        energyRestored: h * 12,
        moodEffect: "calmer",
        hoursSlept: h,
        description: t.slept(h),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "rest",
    effect: "simulated-write",
    description: t.tools.rest.does,
    inputSchema: {
      type: "object",
      properties: {
        activity: {
          type: "string",
          description: t.tools.rest.activity,
        },
      },
      required: [],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { activity } = input as { activity?: string };
      const energyRestored = randInt(5, 10);
      const desc = activity
        ? t.restedWith(activity)
        : t.rested;
      return {
        energyRestored,
        description: desc,
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "work",
    effect: "simulated-write",
    description: t.tools.work.does,
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: t.tools.work.task },
        duration: {
          type: "string",
          enum: ["short", "medium", "long"],
          description: t.tools.work.duration,
        },
      },
      required: ["task", "duration"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { task, duration } = input as {
        task: string;
        duration: "short" | "medium" | "long";
      };
      const costs: Record<string, number> = {
        short: randInt(5, 10),
        medium: randInt(15, 25),
        long: randInt(30, 45),
      };
      return {
        result: t.worked(task, t.durations[duration]),
        energyCost: costs[duration],
        satisfaction: pick(...t.workQualities),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "exercise",
    effect: "simulated-write",
    description: t.tools.exercise.does,
    inputSchema: {
      type: "object",
      properties: {
        type: { type: "string", description: t.tools.exercise.type },
      },
      required: ["type"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { type: exerciseType } = input as { type: string };
      return {
        energyCost: 20,
        healthEffect: "+fitness",
        moodEffect: pick(...t.exerciseMoods),
        description: t.exercised(exerciseType),
        tick: ctx.tickCount,
      };
    },
  },
];

/* ------------------------------------------------------------------ */
/*  farming                                                            */
/* ------------------------------------------------------------------ */

const farmingTools = (t: LifeSkillTexts): AgentTool[] => [
  {
    name: "plant",
    effect: "simulated-write",
    description: t.tools.plant.does,
    inputSchema: {
      type: "object",
      properties: {
        crop: { type: "string", description: t.tools.plant.crop },
        area: { type: "string", description: t.tools.plant.area },
      },
      required: ["crop", "area"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { crop, area } = input as { crop: string; area: string };
      const harvestDays = randInt(30, 90);
      const conditions = pick(...t.soils);
      return {
        planted: true,
        crop,
        area,
        estimatedHarvest: t.days(harvestDays),
        conditions: t.soil(conditions),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "harvest",
    effect: "simulated-write",
    description: t.tools.harvest.does,
    inputSchema: {
      type: "object",
      properties: {
        crop: { type: "string", description: t.tools.harvest.crop },
      },
      required: ["crop"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { crop } = input as { crop: string };
      const quantity = randInt(10, 100);
      return {
        harvested: true,
        crop,
        quantity: `${quantity} kg`,
        quality: pick(...t.harvestQualities),
        description: t.harvested(quantity, crop),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "water_crops",
    effect: "simulated-write",
    description: t.tools.water_crops.does,
    inputSchema: {
      type: "object",
      properties: {
        area: { type: "string", description: t.tools.water_crops.area },
      },
      required: ["area"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { area } = input as { area: string };
      const waterUsed = randInt(50, 200);
      const conditions = pick(...t.cropConditions);
      return {
        watered: true,
        area,
        waterUsed: t.litres(waterUsed),
        cropCondition: conditions,
        description: t.watered(area, conditions),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "check_weather",
    effect: "read",
    description: t.tools.check_weather.does,
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
    async execute(_input: unknown, ctx: WorldContext) {
      const temp = randInt(5, 38);
      return {
        temperature: `${temp}°C`,
        conditions: pick(...t.skies),
        forecast: pick(...t.forecasts),
        rainProbability: `${randInt(0, 100)}%`,
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "tend_animals",
    effect: "simulated-write",
    description: t.tools.tend_animals.does,
    inputSchema: {
      type: "object",
      properties: {
        animal: {
          type: "string",
          description: t.tools.tend_animals.animal,
        },
        action: {
          type: "string",
          enum: ["feed", "milk", "check"],
          description: t.tools.tend_animals.action,
        },
      },
      required: ["animal", "action"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { animal, action } = input as {
        animal: string;
        action: "feed" | "milk" | "check";
      };
      const actionDescriptions: Record<string, string> = {
        feed: t.fed(animal),
        milk: t.milked(animal, randFloat(2, 8)),
        check: t.checked(animal, pick(...t.checkups)),
      };
      const conditions = pick(...t.animalConditions);
      return {
        result: actionDescriptions[action],
        animalCondition: conditions,
        tick: ctx.tickCount,
      };
    },
  },
];

/* ------------------------------------------------------------------ */
/*  technology                                                         */
/* ------------------------------------------------------------------ */

const technologyTools = (t: LifeSkillTexts): AgentTool[] => [
  {
    name: "code",
    effect: "simulated-write",
    description: t.tools.code.does,
    inputSchema: {
      type: "object",
      properties: {
        project: {
          type: "string",
          description: t.tools.code.project,
        },
        task: {
          type: "string",
          description: t.tools.code.task,
        },
      },
      required: ["project", "task"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { project, task } = input as {
        project: string;
        task: string;
      };
      const progress = randInt(10, 100);
      const hasBugs = worldRandom() < 0.3;
      const result: Record<string, unknown> = {
        result: t.coded(task, project),
        progress: `${progress}%`,
        tick: ctx.tickCount,
      };
      if (hasBugs) {
        const bugs = randInt(1, 5);
        result.bugsFound = bugs;
        result.description = t.bugs(bugs);
      } else {
        result.description = t.noBugs;
      }
      return result;
    },
  },
  {
    name: "browse_internet",
    effect: "simulated-write",
    description: t.tools.browse_internet.does,
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: t.tools.browse_internet.query,
        },
      },
      required: ["query"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { query } = input as { query: string };
      const selected = t.searchResults(query).slice(0, randInt(2, 5));
      return {
        results: selected,
        summary: t.searched(selected.length, query),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "check_email",
    effect: "simulated-write",
    description: t.tools.check_email.does,
    inputSchema: {
      type: "object",
      properties: {},
      required: [],
    },
    async execute(_input: unknown, ctx: WorldContext) {
      const count = randInt(1, 4);
      const emails = Array.from({ length: count }, (_, i) => {
        const from = t.senders[i % t.senders.length]!;
        return { from, subject: t.emailSubjects[i % t.emailSubjects.length], preview: t.emailPreview(from) };
      });
      return {
        emails,
        description: t.unread(count),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "build_app",
    effect: "simulated-write",
    description: t.tools.build_app.does,
    inputSchema: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: t.tools.build_app.name,
        },
        feature: {
          type: "string",
          description: t.tools.build_app.feature,
        },
      },
      required: ["name", "feature"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { name, feature } = input as {
        name: string;
        feature: string;
      };
      return {
        progress: `${randInt(20, 95)}%`,
        status: pick(...t.appStatuses),
        nextStep: pick(...t.nextSteps),
        description: t.builtApp(name, feature),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "fix_device",
    effect: "simulated-write",
    description: t.tools.fix_device.does,
    inputSchema: {
      type: "object",
      properties: {
        device: {
          type: "string",
          description: t.tools.fix_device.device,
        },
        problem: {
          type: "string",
          description: t.tools.fix_device.problem,
        },
      },
      required: ["device", "problem"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { device, problem } = input as {
        device: string;
        problem: string;
      };
      const fixed = worldRandom() > 0.2;
      return {
        fixed,
        device,
        diagnosis: pick(...t.diagnoses),
        description: fixed
          ? t.repaired(device, problem)
          : t.notRepaired(device),
        tick: ctx.tickCount,
      };
    },
  },
];

/* ------------------------------------------------------------------ */
/*  spiritual                                                          */
/* ------------------------------------------------------------------ */

const spiritualTools = (t: LifeSkillTexts): AgentTool[] => [
  {
    name: "pray",
    effect: "simulated-write",
    description: t.tools.pray.does,
    inputSchema: {
      type: "object",
      properties: {
        intention: {
          type: "string",
          description: t.tools.pray.intention,
        },
      },
      required: [],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { intention } = input as { intention?: string };
      const desc = intention
        ? t.prayedFor(intention)
        : t.prayed;
      return {
        experience: pick(...t.prayers),
        moodEffect: "+peace",
        energyEffect: 10,
        description: desc,
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "counsel",
    effect: "simulated-write",
    description: t.tools.counsel.does,
    inputSchema: {
      type: "object",
      properties: {
        person: {
          type: "string",
          description: t.tools.counsel.person,
        },
        issue: {
          type: "string",
          description: t.tools.counsel.issue,
        },
      },
      required: ["person", "issue"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { person, issue } = input as {
        person: string;
        issue: string;
      };
      return {
        advice: pick(...t.advice),
        socialEffect: "+trust",
        description: t.advised(person, issue),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "organize_event",
    effect: "simulated-write",
    description: t.tools.organize_event.does,
    inputSchema: {
      type: "object",
      properties: {
        eventType: {
          type: "string",
          description: t.tools.organize_event.eventType,
        },
        participants: {
          type: "array",
          items: { type: "string" },
          description: t.tools.organize_event.participants,
        },
      },
      required: ["eventType"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { eventType, participants } = input as {
        eventType: string;
        participants?: string[];
      };
      const estimate = participants
        ? participants.length + randInt(5, 20)
        : randInt(10, 50);
      return {
        planned: true,
        details: t.eventDetails(eventType),
        attendanceEstimate: estimate,
        participants: participants ?? [],
        description: t.organized(eventType, estimate),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "meditate",
    effect: "simulated-write",
    description: t.tools.meditate.does,
    inputSchema: {
      type: "object",
      properties: {
        duration: {
          type: "string",
          enum: ["short", "medium", "long"],
          description: t.tools.meditate.duration,
        },
      },
      required: ["duration"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { duration } = input as {
        duration: "short" | "medium" | "long";
      };
      return {
        clarity: t.clarity[duration],
        moodEffect: "+serene",
        description: t.meditated(t.durations[duration], t.clarity[duration]),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "bless",
    effect: "simulated-write",
    description: t.tools.bless.does,
    inputSchema: {
      type: "object",
      properties: {
        target: {
          type: "string",
          description: t.tools.bless.target,
        },
        occasion: {
          type: "string",
          description: t.tools.bless.occasion,
        },
      },
      required: ["target"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { target, occasion } = input as {
        target: string;
        occasion?: string;
      };
      const desc = occasion
        ? t.blessedFor(target, occasion)
        : t.blessed(target);
      return {
        blessing: pick(...t.blessings),
        socialEffect: "+reverence",
        description: desc,
        tick: ctx.tickCount,
      };
    },
  },
];

/* ------------------------------------------------------------------ */
/*  academic                                                           */
/* ------------------------------------------------------------------ */

const academicTools = (t: LifeSkillTexts): AgentTool[] => [
  {
    name: "study",
    effect: "simulated-write",
    description: t.tools.study.does,
    inputSchema: {
      type: "object",
      properties: {
        subject: {
          type: "string",
          description: t.tools.study.subject,
        },
        duration: {
          type: "string",
          enum: ["short", "medium", "long"],
          description: t.tools.study.duration,
        },
      },
      required: ["subject", "duration"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { subject, duration } = input as {
        subject: string;
        duration: "short" | "medium" | "long";
      };
      const comprehensionMap: Record<string, string> = {
        short: pick(...t.comprehension.short),
        medium: pick(...t.comprehension.medium),
        long: pick(...t.comprehension.long),
      };
      const energyCosts: Record<string, number> = {
        short: randInt(5, 10),
        medium: randInt(15, 25),
        long: randInt(30, 40),
      };
      return {
        learned: t.studied(subject, t.durations[duration]),
        comprehension: comprehensionMap[duration],
        energyCost: energyCosts[duration],
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "research",
    effect: "simulated-write",
    description: t.tools.research.does,
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          description: t.tools.research.topic,
        },
        method: {
          type: "string",
          enum: ["literature", "experimental", "survey"],
          description: t.tools.research.method,
        },
      },
      required: ["topic", "method"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { topic, method } = input as {
        topic: string;
        method: "literature" | "experimental" | "survey";
      };
      return {
        findings: pick(...t.findings(topic)),
        significance: pick(...t.significances),
        method: t.methods[method],
        description: t.researched(topic, t.methods[method]),
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "take_notes",
    effect: "simulated-write",
    description: t.tools.take_notes.does,
    inputSchema: {
      type: "object",
      properties: {
        content: {
          type: "string",
          description: t.tools.take_notes.content,
        },
        category: {
          type: "string",
          description: t.tools.take_notes.category,
        },
      },
      required: ["content"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { content, category } = input as {
        content: string;
        category?: string;
      };
      const cat = category ?? t.generalCategory;
      const words = content.split(/\s+/).length;
      return {
        saved: true,
        summary: t.notesSaved(words, cat),
        category: cat,
        tick: ctx.tickCount,
      };
    },
  },
  {
    name: "present_findings",
    effect: "simulated-write",
    description: t.tools.present_findings.does,
    inputSchema: {
      type: "object",
      properties: {
        topic: {
          type: "string",
          description: t.tools.present_findings.topic,
        },
        audience: {
          type: "string",
          description: t.tools.present_findings.audience,
        },
      },
      required: ["topic", "audience"],
    },
    async execute(input: unknown, ctx: WorldContext) {
      const { topic, audience } = input as {
        topic: string;
        audience: string;
      };
      const numQuestions = randInt(1, 3);
      const questions: string[] = [];
      const available = t.talkQuestions(topic);
      for (let i = 0; i < numQuestions && available.length > 0; i++) {
        const idx = Math.floor(worldRandom() * available.length);
        questions.push(available.splice(idx, 1)[0] as string);
      }
      return {
        reaction: pick(...t.talkReactions),
        questions,
        socialEffect: "+academic_standing",
        description: t.presented(topic, audience),
        tick: ctx.tickCount,
      };
    },
  },
];

/* ------------------------------------------------------------------ */
/*  Skill-tools map                                                    */
/* ------------------------------------------------------------------ */

/** Cooking and crafting have no tools yet. */
const skillTools = perLocale((locale): Record<SkillCategory, AgentTool[]> => {
  const t = lifeSkillTexts[locale];
  return {
    movement: movementTools(t),
    social: socialTools(t),
    physical: physicalTools(t),
    farming: farmingTools(t),
    technology: technologyTools(t),
    spiritual: spiritualTools(t),
    academic: academicTools(t),
    cooking: [],
    crafting: [],
  };
});

/* ------------------------------------------------------------------ */
/*  Plugin class                                                       */
/* ------------------------------------------------------------------ */

export class LifeSkillsPlugin implements WorldSimPlugin {
  readonly name = "life-skills";
  readonly version = "1.0.0";
  readonly parallel = true;

  /** The tools in the language of the world. */
  readonly toolsIn: (locale: Locale) => AgentTool[];

  constructor(categories?: SkillCategory[]) {
    this.toolsIn = perLocale((locale) => {
      const tools = skillTools(locale);
      return (categories ?? (Object.keys(tools) as SkillCategory[])).flatMap((c) => tools[c] ?? []);
    });
  }

  get tools(): AgentTool[] {
    return this.toolsIn(DEFAULT_LOCALE);
  }

  static getToolsForSkills(skills: SkillCategory[], locale: Locale = DEFAULT_LOCALE): AgentTool[] {
    return skills.flatMap((s) => skillTools(locale)[s] ?? []);
  }

  static getToolNamesForSkills(skills: SkillCategory[]): string[] {
    return LifeSkillsPlugin.getToolsForSkills(skills).map((t) => t.name);
  }
}
