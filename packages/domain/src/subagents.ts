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

export const SUBAGENTS_NOTE = `You can send out subagents: return "subagents": [{"title": "a few words", "task": "...", "model": "id from reference.models, if it should not be yours", "effort": "level"}] (at most ${SUBAGENTS.perReply} in one reply, as often as you want) in a reply that goes on working, also together with "search", "read" or "open": all of it runs at the same time. They work at the same time, with the same documents, memory, web access and abilities as you, but know nothing of this chat or of each other: write everything a task needs into it, and what to report. You go on when all are done; their reports are then in reference.subagents. Check them like any other source; only you answer the user. When and how many to send is up to the user's instructions; where they say nothing, use them only for parts that are large and independent.`;

/** What a subagent is asked with, instead of the user's question. */
export const subagentTask = (task: string) =>
  `You are a subagent: another agent of this app sent you to do one part of its work. Do exactly this task and answer with a complete report for that agent, with sources; the user does not read it. You cannot ask anybody: say in the report what stayed open.\n\n${task}`;
