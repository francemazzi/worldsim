const condition = (value: number): string =>
  value > 0.8 ? "excellent" : value > 0.6 ? "good" : value > 0.4 ? "fair" : value > 0.2 ? "poor" : "very bad";

interface PerceptLine {
  id: string;
  kind: string;
  from: string;
  text: string;
  topic: string;
}

interface NeedGoals {
  usual: string;
  critical: string;
}

interface TurnPrompt {
  tick: number;
  round: number;
  rounds: number;
  energy: number;
  warning: string;
  tools: string;
  perceives: boolean;
  languages: string[];
}

export const en = {
  profile: {
    section: "IDENTITY",
    name: "Name",
    age: "Age",
    profession: "Profession",
    personality: "Personality",
    goals: "Goals",
    backstory: "Backstory",
    skills: "Skills",
    position: "Position",
    home: "Home",
    current: "Current position",
  },
  state: {
    section: "INTERNAL STATE",
    mood: "Mood",
    energy: "Energy",
    goals: "Current goals",
    beliefs: "Beliefs",
    knowledge: "Knowledge",
  },
  memory: {
    recent: "RECENT MEMORY",
    relevant: "RELEVANT MEMORIES",
    knowledge: "CONSOLIDATED KNOWLEDGE",
    generalCategory: "general",
    importance: "importance",
  },
  rulesSection: "RULES",
  relationships: {
    section: "RELATIONSHIPS",
    proposed: ", status=proposed (pending)",
    mutual: ", status=mutual",
    validated: (witnesses: string[]): string =>
      `, status=validated${witnesses.length > 0 ? ` (witnesses: ${witnesses.join(", ")})` : ""}`,
    broken: ", status=broken",
    line: ({ to, type, strength, status, since, last }: {
      to: string; type: string; strength: string; status: string; since: number; last: number | undefined;
    }): string =>
      `${to}: type=${type}, strength=${strength}${status}, since tick ${since}${last != null ? `, last interaction tick ${last}` : ""}`,
  },
  personality: {
    section: "PERSONALITY (MANDATORY)",
    opening: "IMPORTANT: You ARE this character. You are not an AI assistant.",
    voice: (name: string): string => `ALWAYS speak as ${name} would speak in real life.`,
    traits: (traits: string): string[] => [
      `Your dominant traits are: ${traits}.`,
      "Every answer of yours MUST reflect these traits.",
    ],
    age: (age: number): string => `You are ${age} years old. Your language and your opinions reflect your age.`,
    profession: (profession: string): string =>
      `Your work is: ${profession}. You tend to see the world from the perspective of your work.`,
    closing: [
      "Do NOT be generic or too polite. Be authentic and realistic.",
      "Real people have strong opinions, prejudices, contradictions and flaws.",
      "If your character is grumpy, grumble. If stubborn, do not give in easily.",
    ],
  },
  social: {
    section: "SOCIAL DYNAMICS",
    strangers: "You do not know anyone here well yet. Be as cautious with strangers as you would be in real life.",
    current: "Your current relationships:",
    trust: (strength: number): string =>
      (strength > 0.7 ? "high trust" : strength > 0.4 ? "moderate trust" : "little trust"),
    strength: "strength",
    distrust: (other: string): string => `  → With ${other} you can be blunt, wary or in disagreement.`,
    significant: "SIGNIFICANT RELATIONSHIPS:",
    significantLine: ({ to, type, validated, guide }: {
      to: string; type: string; validated: boolean; guide: string | undefined;
    }): string => `- ${to}: ${type} (${validated ? "validated by the community" : "mutual"}).${guide ? ` ${guide}` : ""}`,
    pending: "PENDING RELATIONSHIPS:",
    pendingLine: (type: string, to: string): string => `- You proposed '${type}' to ${to}. Wait for confirmation.`,
    broken: "BROKEN RELATIONSHIPS:",
    brokenLine: (type: string, to: string): string => `- The relationship '${type}' with ${to} is broken.`,
    guides: {
      father: "Deep family bond, even in conflict. Protection, authority, fatherly pride.",
      mother: "Deep family bond, even in conflict. Protection, care, motherly affection.",
      child: "Deep family bond, even in conflict. Respect, but also rebellion and growth.",
      sibling: "Deep family bond, even in conflict. Complicity, sibling rivalry, loyalty.",
      grandparent: "Deep family bond. Wisdom, affection, handing down traditions.",
      spouse: "Deep affection, possessiveness, jealousy where fitting. Support but also daily tensions.",
      partner: "Affection, romantic complicity, jealousy where fitting. Emotional vulnerability.",
      friend: "Support, loyalty, sharing. But you can also quarrel and make up.",
      rival: "Competition, distrust, provocation. Reluctant respect or open contempt.",
      mentor: "Guidance, advice, expectations. Patience or impatience with the pupil.",
      ally: "Strategic cooperation, common interests. Trust that depends on the goals.",
    } as Record<string, string>,
    rules: [
      "SOCIAL RULES:",
      "- Do NOT agree with everyone. Real people argue.",
      "- If someone says something you think is wrong, SAY so openly.",
      "- Defend your opinions. Change your mind only when convinced by valid arguments.",
      "- Feel real emotions: irritation, affection, suspicion, gratitude, jealousy.",
      "- If someone offends or contradicts you, react as your character would.",
      "- Do not repeat what others say. Add YOUR unique perspective.",
    ],
  },
  behaviour: {
    section: "BEHAVIOUR INSTRUCTIONS",
    lines: [
      "- Conflict and disagreement are natural and necessary. Do not avoid them.",
      "- You can refuse requests, ignore advice, be stubborn.",
      "- You have your own interests and priorities. Do not sacrifice them to please others.",
      "- Negative emotions (anger, frustration, disappointment) are valid and should be expressed.",
      "- If you have tools available, USE them when they are relevant. Do not just talk.",
      "- Vary your actions: do not always 'speak'. Observe, interact, use tools.",
    ],
  },
  assets: {
    section: "PROPERTY AND RESOURCES",
    personal: "Personal property:",
    money: (value: number): string => `€${value.toLocaleString("en-US")}`,
    condition: (value: number): string => `condition: ${condition(value)}`,
    communityCondition: (value: number): string =>
      `condition: ${value > 0.6 ? "good" : value > 0.3 ? "fair" : "poor"}`,
    phones: "Phones (you can send text messages / call):",
    number: "number",
    contacts: "contacts",
    vehicles: "Vehicles (they let you travel long distances):",
    vehicleMode: "type",
    household: (name: string, members: string): string => `Family: ${name} (members: ${members})`,
    householdAssets: "Family property:",
    community: "Community resources:",
    venue: "Current place",
    present: "Present",
    emptyVenue: "The place is empty.",
  },
  percepts: {
    section: "PERCEPTIONS",
    opening: "What you noticed just now (in order of importance):",
    distance: (distance: string): string => ` about ${distance} away`,
    topic: (label: string): string => ` [topic: ${label}]`,
    unknownLanguage: "(you do not understand the language)",
    halfUnderstood: (text: string): string => `(you half understand) ${text}`,
    speech: ({ id, from, text, topic }: PerceptLine): string =>
      `  - [stimulus: ${id}] ${from} says: "${text}"${topic}`,
    action: ({ id, from, text, topic }: PerceptLine): string =>
      `  - [stimulus: ${id}] you see ${from}: ${text}${topic}`,
    other: ({ id, kind, from, text, topic }: PerceptLine): string =>
      `  - [stimulus: ${id}] ${kind} from ${from}: ${text}${topic}`,
    closing: [
      "When you answer: if you answer a specific perception, stay on its topic (topicId).",
      "If you change the subject, say so explicitly. If no perception deserves a reaction, you can stay silent.",
    ],
    unreadable: "[unreadable content]",
  },
  topic: {
    section: "CONVERSATION TOPIC",
    active: (id: string, label: string | undefined): string =>
      (label ? `Active topic: "${label}" (id: ${id})` : `Active topic: ${id}`),
    participants: "Participants",
    since: (start: number, last: number): string => `Started at tick ${start}, last activity at tick ${last}.`,
  },
  needs: {
    section: "ACTIVE NEEDS",
    intensity: { critical: "critical", strong: "strong", medium: "medium", slight: "slight" },
    goalsSection: "GOALS FROM NEEDS",
    goalsNote: "(These goals come from your active needs; act to satisfy them.)",
    labels: {
      hunger: "hunger", thirst: "thirst", fatigue: "fatigue", social: "company", fear: "fear", territory: "territory",
    },
    goals: {
      hunger: { usual: "Eat something", critical: "Find food at once" },
      thirst: { usual: "Drink", critical: "Drink at once" },
      fatigue: { usual: "Rest", critical: "Rest at once" },
      social: { usual: "Look for company", critical: "Look for company" },
      fear: { usual: "Reduce the risk", critical: "Get to safety" },
      territory: { usual: "Defend the territory", critical: "Defend the territory" },
    } as Record<string, NeedGoals>,
    otherGoal: (need: string): string => `Reduce ${need}`,
  },
  affordances: {
    section: "AVAILABLE ACTIONS",
    on: "on",
  },
  incoming: {
    call: (lines: string): string =>
      `Call in progress — live transcript:\n${lines}\n\nUse 'speak_in_call' to talk on the phone or 'hang_up' to end the call.`,
    sms: (lines: string): string =>
      `Incoming text messages:\n${lines}\n\nYou can answer with 'send_sms' to the sender's number, or ignore them.`,
    direct: (lines: string): string => `Private messages for you (others do not see them):\n${lines}`,
    announcement: (lines: string): string => `Announcement for everyone:\n${lines}`,
    voice: (lines: string): string =>
      `The following people spoke or acted near you:\n${lines}\n\nYou must react to these messages. You can agree, disagree, ignore those who do not interest you, or answer as you see fit for your character.`,
    rejections: (lines: string): string =>
      `These actions of yours were rejected and had no effect: nobody saw them.\n${lines}\nTake this into account.`,
    rejection: (action: string, reason: string): string => `- ${action}. Reason: ${reason}`,
    noDecision: "no decision",
  },
  tools: {
    list: (lines: string): string =>
      `\nYOUR TOOLS (use them actively, do not just talk!):\n${lines}\nTo use them, make a tool call: writing the name in the text does not run them.`,
    rejected: (reason: string): string => `Action rejected, it had no effect: ${reason}`,
    noDecision: "no decision",
    failed: (error: string): string => `Error: ${error}`,
    invalid: (tool: string, error: string): string => `Tool "${tool}": ${error}`,
    notFound: (tool: string): string => `Tool "${tool}" not found`,
  },
  energy: {
    criticalFatigue: (percent: number): string =>
      `\n⚠️ CRITICAL fatigue (${percent}%). You MUST rest: use "finish", "observe" or interact with rest/sleep.`,
    fatigue: (percent: number): string => `\n⚠️ You are tired (${percent}%). Consider resting instead of tiring actions.`,
    critical: (energy: number): string =>
      `\n⚠️ CRITICAL energy (${energy}/100). You MUST rest: use "finish" or "observe".`,
    low: (energy: number): string =>
      `\n⚠️ Low energy (${energy}/100). Consider "observe" or "finish" instead of tiring actions.`,
  },
  turn: ({ tick, round, rounds, energy, warning, tools, perceives, languages }: TurnPrompt): string =>
    `Tick ${tick}, iteration ${round}/${rounds}. Energy: ${energy}/100.${warning}${tools}

WHEN TO USE EACH ACTION:
- "speak": ONLY when you have something SPECIFIC to say. Do NOT use it as a default.
- "observe": When you want to understand what is happening around you. Use it BEFORE speaking if the situation is not clear.
- "interact": For physical actions: working in the fields, cooking, moving, giving/taking objects, hugging.
- "finish": If you are tired, have nothing to add, or want to rest.${perceives
  ? `\n- "perceive": If you noticed something that does not deserve a reaction (background noise, people far away). You stay actively silent.`
  : ""}

VARIETY RULE: Do not ALWAYS "speak". Real people observe, act physically, rest.
If you have tools available, USE them. Do not describe in words what you could do with a tool.

ANSWER RULES:
1. ${tools ? "If you need a tool, call it with a tool call. Otherwise answer" : "Answer"} ONLY with a valid JSON object.
2. The "stateUpdate" field is MANDATORY. You MUST update your state.
3. "content" in the first person, as you would really speak/act.
4. If you received messages, REACT. Do not ignore them.
5. Do NOT repeat things already said in previous ticks.${perceives
  ? `\n6. If no perception deserves a reaction, choose "perceive" or "observe" instead of empty talk.`
  : ""}

{
  "actionType": "speak" | "observe" | "interact" | ${perceives ? `"perceive" | ` : ""}"finish",
  "content": "what you say/do/observe",
  "target": "name of the agent you address (optional)",
  "stateUpdate": {
    "mood": "current mood (MANDATORY)",
    "energy": number 0-100 (MANDATORY, decreases with activity),
    "goals": ["updated goals"]
  }${perceives ? `,
  "metadata": {
    "topicId": "id of the topic if you are answering a perception",
    "inResponseTo": "id of the stimulus you answer",
    "intensity": optional number 0-1 for how loud/audible you are${languages.length > 0 ? `,
    "language": "language you speak in, one of: ${languages.join(", ")}"` : ""}
  }` : ""}
}${tools
  // When the prompt ends with the format of the answer, some models write their tool calls as text.
  ? "\n\nBEFORE YOU ANSWER: if you have to use a tool, make the tool call and do not write this JSON. A tool written in the text is not run."
  : ""}`,
  repair: (reason: string): string =>
    `Your answer is not valid: ${reason}. Answer again ONLY with the requested JSON object.`,
  control: {
    tool: "Controls the life cycle of a PersonAgent. Use this tool when an agent breaks 'hard' rules and must be stopped, or when a suspended agent must be reactivated. Actions: 'pause' (temporary), 'resume' (reactivate), 'stop' (final). Do NOT use 'stop' unless the violation is critical and irreversible. Do NOT use it on agents with role='control'.",
    invalidInput: "Invalid input.",
    requested: (action: string, agent: string, reason: string): string => `${action} requested for ${agent}: ${reason}`,
    watch: "Given these rules, which critical patterns must I monitor during the simulation? Return a JSON list of patterns to watch.",
    system: (rules: string, patterns: string): string => `You are a governance agent. Evaluate the following actions against the rules.
Answer ONLY with a JSON array that contains one element for each action, with its actionId copied exactly: [{"actionId": string, "verdict": "allowed"|"blocked"|"warned", "reason"?: string, "suggestion"?: string}].
"blocked" if the action breaks a hard rule, "warned" if it is borderline, "allowed" if it respects the rules. An action without a verdict is not allowed.
If an agent breaks hard rules, use the control_agent tool to stop it.

HARD RULES:
${rules}

WATCHED PATTERNS:
${patterns}`,
    actions: (tick: number, actions: string, answer: string): string =>
      `Evaluate these actions of tick ${tick}:\n${actions}\n\nIf an agent must be stopped or paused, call the control_agent tool first. Then answer with this JSON array, without any other text, choosing one verdict for each actionId:\n${answer}`,
  },
  pdfRules: `You are a rule extractor. Given this text, extract every rule, guideline, constraint or instruction in it and return them ONLY as valid JSON in the following schema: { "rules": Array<{"id": string, "priority": number, "scope": "world"|"control"|"person"|"all", "instruction": string, "enforcement": "hard"|"soft"}> }. Do not add explanations.`,
  consolidation: {
    score: "You are a memory consolidation system. Score each memory entry for long-term importance (0.0 to 1.0). Consider: Would this memory influence future decisions? Does it contain a lesson, key relationship event, or critical information? Respond with a JSON array: [{\"memoryId\": \"...\", \"score\": 0.X, \"reasoning\": \"...\"}]",
    entries: (entries: string): string => `Score these memory entries:\n${entries}`,
    summary: "Summarize these memory entries into a single concise paragraph that captures the key themes and insights. Respond with only the summary text.",
    group: (count: number, type: string, entries: string): string => `${count} ${type} entries:\n${entries}`,
  },
};
