// Helpers an agent sends out: each works on one task of its own, in the same
// way and with the same reach as the agent, and reports back to it alone.
import { z } from 'zod';
import { effortSchema } from './chat-models';

export const SUBAGENTS = {
  /** Sent out with one reply; there is no limit for a question. */
  perReply: 100,
  /** At work at the same moment; the others wait for a free place. */
  atOnce: 12,
  title: 120,
  task: 12_000,
  /** Characters of one report, and of all reports shown at once. */
  report: 24_000,
  reports: 90_000,
  /** Minutes until the agent looks after them, unless it says otherwise. */
  check: 5,
  longestCheck: 120,
  /** Of those at work, shown at once, with their latest steps. */
  listed: 100,
  steps: 4,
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
});
export type OfferedSubagent = z.infer<typeof offeredSubagentSchema>;

/** Sent as reference.subagents. */
export const subagentReportSchema = z.strictObject({
  title: z.string().max(SUBAGENTS.title),
  text: z.string().max(SUBAGENTS.report),
});
export type SubagentReport = z.infer<typeof subagentReportSchema>;

export const SUBAGENTS_NOTE = `You can send out subagents: return "subagents": [{"title": "a few words", "task": "...", "model": "id from reference.models, if it should not be yours", "effort": "level"}] (at most ${SUBAGENTS.perReply} in one reply, as often as you want) in a reply that goes on working, also together with "search", "read" or "open": all of it runs at the same time. They work at the same time, with the same documents, memory, web access and abilities as you, but know nothing of this chat or of each other: write everything a task needs into it, and what to report. You go on when all are done; their reports are then in reference.subagents. Before that you are asked after ${SUBAGENTS.check} minutes, or after "checkAfter": minutes, so that you can look after them. Check them like any other source; only you answer the user. When and how many to send, and on which model, is up to the user: follow the instructions, and also what your memory notes as the user's preference about it, without being asked again. Where neither says anything, send them for parts that are large and independent, and when a task has three or more independent things to look into (places, sites, products) that each need several steps: then up to three, from your first reply on, each with its share, on the lightest model of the same provider that is good enough. What one search each settles needs none: put those searches into one reply.`;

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
export const CREW_NOTE = `reference.crew lists your subagents that have not reported yet: how long each is at work and what it did last. "open" with its id shows its task, all its steps and what it has found so far. You manage them: "stopSubagents": ["id", ...] (or ["all"]) ends them at once; what they had found then stands in reference.subagents and you are asked again. To divide a task that is too large, goes in circles or is stuck, stop it and return in the same reply smaller tasks as "subagents", with what it already found written into them. You may also search, read, open or write yourself meanwhile. A reply with none of this waits for them: you are asked again when all are done, when the user writes something, or after "checkAfter": minutes (${SUBAGENTS.check} without it). While any is at work your answer is not final and the user does not get it; if you have enough without them, stop them and then answer. Leave those that make progress alone.`;

/** What a subagent is asked with, instead of the user's question. */
export const subagentTask = (task: string) =>
  `You are a subagent: another agent of this app sent you to do one part of its work. Do exactly this task and answer with a complete report for that agent, with sources; the user does not read it. You cannot ask anybody: say in the report what stayed open.\n\n${task}`;
