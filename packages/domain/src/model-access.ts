// Which models are local. The AI service answers for local and external models
// at one address with one key, so the model's name is what separates them.

/** Hosted by the university: free, and the data stays there. */
const LOCAL = /^(?:alias\.[\w.]+-local|kit\.[\w.-]+)$/i;
const EXTERNAL =
  /^(?:azure|google|openai|anthropic|aws|bedrock|vertex_ai|mistral|gemini)[./]|^alias\.[\w.]+-(?:gpt|claude|gemini)$/i;

/**
 * True only for names known to be local; anything unknown counts as external.
 * `extra` are names the administrator declared local, for another service.
 * A known external name stays external even if it is listed there.
 */
export const isLocalModel = (id: string, extra: string[] = []) =>
  !EXTERNAL.test(id) && (LOCAL.test(id) || extra.includes(id));

/** Workers one team may run at the same time. 0: the leader works alone. */
export const TEAM_WORKERS = { min: 0, max: 8, default: 3 } as const;
/** Subtasks one split may create. */
export const TEAM_SUBTASKS = 12;
