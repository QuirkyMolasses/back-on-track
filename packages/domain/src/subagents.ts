// Helpers an agent sends out: each works on one task of its own, in the same
// way and with the same reach as the agent, and reports back to it alone.
import { z } from 'zod';
import { agentScopeSchema } from './agent-scope';
import { effortSchema } from './chat-models';

export const SUBAGENTS = {
  /** Sent out with one reply; there is no limit for a question. */
  perReply: 100,
  /** At work at the same moment; the others wait for a free place. */
  atOnce: 12,
  title: 120,
  task: 12_000,
  /** What the report is to look like. */
  shape: 1_500,
  /** Characters of one report, and of all reports shown at once. */
  report: 24_000,
  reports: 90_000,
  /** Minutes until the agent looks after them, unless it says otherwise. */
  check: 5,
  /** While all of them get on, unless it says otherwise. */
  quiet: 20,
  longestCheck: 120,
  /** Of those at work, shown at once, with their latest steps. */
  listed: 100,
  steps: 4,
  /** Pages that came up again and again and nobody opened. */
  unchecked: 8,
  /** Reports kept for later questions, and characters of their tasks. */
  kept: 60,
  keptTask: 2_000,
} as const;

/** As the model returns one. */
export const offeredSubagentSchema = z.object({
  title: z
    .string()
    .transform((text) =>
      text.replace(/\s+/g, ' ').trim().slice(0, SUBAGENTS.title),
    )
    .optional()
    .catch(undefined),
  task: z.string().trim().min(1).max(SUBAGENTS.task),
  model: z.string().max(200).optional().catch(undefined),
  effort: effortSchema.optional().catch(undefined),
  /** The form of its report; becomes part of the task. */
  report: z
    .string()
    .transform((text) => text.trim().slice(0, SUBAGENTS.shape))
    .optional()
    .catch(undefined),
});
export type OfferedSubagent = z.infer<typeof offeredSubagentSchema>;

const count = z.number().nonnegative();
/** What one took and how it ended: written by the app, never by a model. */
export const subagentRunSchema = z.strictObject({
  ended: z.enum(['done', 'failed', 'stopped']),
  minutes: count,
  requests: count,
  searches: count,
  /** Opened, not only found. */
  pages: count,
  input: count,
  cached: count.nullable(),
  output: count,
  /** Some of the tokens are estimated. */
  estimated: z.boolean(),
  /** Dollars; null unless the service said it for every request. */
  cost: count.nullable(),
  /** Came up in several searches; neither opened nor in the report. */
  unchecked: z.array(z.string().max(2_400)).max(SUBAGENTS.unchecked).optional(),
});
export type SubagentRun = z.infer<typeof subagentRunSchema>;

const thousands = (tokens: number) =>
  tokens < 1_000 ? String(tokens) : `${Math.round(tokens / 1_000)}k`;
/** In one line, for the steps and for the agent. */
export const runLine = (run: SubagentRun) =>
  [
    run.ended,
    `${run.minutes} min`,
    `${run.requests} requests`,
    `${run.searches} searches`,
    `${run.pages} pages opened`,
    `${run.estimated ? '≈ ' : ''}${thousands(run.input)} tokens in${
      run.cached === null ? '' : ` (${thousands(run.cached)} from the cache)`
    }, ${thousands(run.output)} out`,
    ...(run.cost ? [`$${run.cost.toFixed(4)}`] : []),
  ].join(', ');

/** Sent as reference.subagents. */
export const subagentReportSchema = z.strictObject({
  /** The same in later questions. */
  id: z.string().max(80).optional(),
  title: z.string().max(SUBAGENTS.title),
  text: z.string().max(SUBAGENTS.report),
  run: subagentRunSchema.optional(),
});
export type SubagentReport = z.infer<typeof subagentReportSchema>;

/**
 * A report as the encrypted vault keeps it, so that a later question opens it
 * instead of doing the work again. It goes with its chat.
 */
export const keptReportSchema = z.strictObject({
  id: z.uuid(),
  scope: agentScopeSchema,
  chatId: z.uuid(),
  title: z.string().max(SUBAGENTS.title),
  task: z.string().max(SUBAGENTS.keptTask),
  text: z.string().min(1).max(SUBAGENTS.report),
  run: subagentRunSchema.optional(),
  at: z.iso.datetime(),
});
export type KeptReport = z.infer<typeof keptReportSchema>;
export const reportId = (id: string) => `report:${id.slice(0, 8)}`;

/** `briefed`: they get the agent's brief, so the task need not repeat it. */
export const subagentsNote = (briefed: boolean) =>
  `You can send out subagents: return "subagents": [{"title": "a few words", "task": "...", "model": "id from reference.models, if it should not be yours", "effort": "level", "report": "what you need back and in which form: for example a table with which columns, at most how many lines, what to leave out"}] (at most ${SUBAGENTS.perReply} in one reply, as often as you want) in a reply that goes on working, also together with "search", "read" or "open": all of it runs at the same time. They work at the same time, with the same documents, memory, web access and abilities as you. ${
    briefed
      ? 'They do not see this chat, but each gets, as reference.shared, the user\'s question, the goal, "known", "questions", "dropped" and the ids of your brief, and the titles of all you sent: so return an up-to-date "brief" in the same reply, and write into a task only its own part, not what the brief, a note or a document already says; give the id instead. What one has found, the others can open.'
      : 'They know nothing of this chat or of each other: write everything a task needs into it.'
  } You go on when all are done; their reports are then in reference.subagents. Each comes with "run", which the app counted itself: how it ended, what it took, and as "unchecked" the pages that came up in several searches but were neither opened nor named in the report; look at those before you rely on a "nothing found". Where reports contradict each other, settle it before you answer. A report stays in reference.contents under its "id", also with later messages: in your brief give that id instead of repeating the report, and open it before you have the same thing looked up again. Before that you are asked after ${SUBAGENTS.check} minutes if one of them does not get on, else after ${SUBAGENTS.quiet}, or after "checkAfter": minutes, so that you can look after them. Check them like any other source; only you answer the user. When and how many to send, and on which model, is up to the user: follow the instructions, and also what your memory notes as the user's preference about it, without being asked again. Where neither says anything, send them for parts that are large and independent, and when a task has three or more independent things to look into (places, sites, products) that each need several steps: then up to three, from your first reply on, each with its share, on the lightest model of the same provider that is good enough. What one search each settles needs none: put those searches into one reply.`;

/** Sent as reference.crew: those that have no report yet. */
export const crewSchema = z
  .array(
    z.strictObject({
      id: z.string().max(40),
      title: z.string().max(SUBAGENTS.title),
      state: z.enum(['waiting', 'working']),
      minutes: z.number().int().nonnegative().optional(),
      model: z.string().max(200).optional(),
      /** What it did last, oldest first. */
      steps: z.array(z.string().max(300)).max(SUBAGENTS.steps).optional(),
    }),
  )
  .max(SUBAGENTS.listed);

/** Sent while some are at work, whatever system prompt is set. */
export const CREW_NOTE = `reference.crew lists your subagents that have not reported yet: how long each is at work and what it did last. "open" with its id shows its task, all its steps and what it has found so far. You manage them: "stopSubagents": ["id", ...] (or ["all"]) ends them at once; what they had found then stands in reference.subagents and you are asked again. To divide a task that is too large, goes in circles or is stuck, stop it and return in the same reply smaller tasks as "subagents", with what it already found written into them. You may also search, read, open or write yourself meanwhile. A reply with none of this waits for them: you are asked again when all are done, when the user writes something, or after "checkAfter": minutes (without it after ${SUBAGENTS.check} if one does not get on, else after ${SUBAGENTS.quiet}). While any is at work your answer is not final and the user does not get it; if you have enough without them, stop them and then answer. Leave those that make progress alone.`;

/** What a subagent is asked with, instead of the user's question. */
export const subagentTask = (task: string) =>
  `You are a subagent: another agent of this app sent you to do one part of its work. Do exactly this task and answer with a report for that agent, with sources; the user does not read it. You cannot ask anybody. Begin with the result, in the form the task asks for, and give all that agent needs to use it without looking anything up again. Leave out what does not meet the conditions of the task, what reference.shared already says and how the work went: the app itself reports how you ended, your searches, pages and tokens, so write no status. End with what you ruled out, one line each with the reason, and with what stayed open. Say that there is nothing only together with what you searched for and which candidates you did not open.\n\n${task}`;
