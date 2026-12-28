// Recorded assistant chats. They live in the account's encrypted vault like
// all other content: encrypted in the browser with the account key, which
// only the account's encryption password unlocks.
import { z } from 'zod';
import { agentScopeSchema } from './agent';
import { briefSchema } from './agent-brief';
import { agentStepsSchema } from './agent-steps';
import { agentDocumentSchema, longDocument } from './agent-document';
import { withoutPhotos } from './photos';
import { AGENT_PLANS, projectProposalSchema } from './agent-plans';

/** Stored chat history is kept under this serialized size (oldest go first). */
export const ASSISTANT_CHAT_BUDGET = 3_000_000;
export const ASSISTANT_CHAT_LIMIT = 200;
export const ASSISTANT_CHAT_TURNS = 100;
export const ASSISTANT_CHAT_ANSWER = 200_000;

export const assistantChatTurnSchema = z
  .object({
    question: z.string().max(20_000),
    /** Summaries of many documents join several replies. */
    answer: z.string().max(ASSISTANT_CHAT_ANSWER),
    sources: z.array(z.string().max(1_000)).max(100),
    at: z.string().datetime(),
    document: agentDocumentSchema.optional(),
    /** A project the assistant offered, and what the user did with it. */
    project: projectProposalSchema.optional(),
    projectStatus: z.enum(['created', 'dismissed']).optional(),
    /** What the assistant did for this answer. */
    steps: agentStepsSchema.optional(),
    /** The agent's own summary after this answer. */
    brief: briefSchema.optional(),
    /** Follow-up questions asked with this answer (answers are kept apart). */
    questions: z
      .array(
        z.strictObject({
          id: z.uuid(),
          text: z.string().min(1).max(AGENT_PLANS.questionChars),
        }),
      )
      .max(AGENT_PLANS.questions)
      .optional(),
  })
  .strict();
export type AssistantChatTurn = z.infer<typeof assistantChatTurnSchema>;

export const assistantChatSchema = z
  .object({
    id: z.string().uuid(),
    scope: agentScopeSchema,
    title: z.string().max(120),
    created_at: z.string().datetime(),
    updated_at: z.string().datetime(),
    turns: z.array(assistantChatTurnSchema).max(ASSISTANT_CHAT_TURNS),
  })
  .strict();
export type AssistantChat = z.infer<typeof assistantChatSchema>;

/**
 * The user's mark on a chat to read later. Kept apart from the chat, so that
 * tabs of an earlier version can still read it.
 */
export const chatMarkSchema = z.strictObject({
  id: z.uuid(),
  toRead: z.boolean(),
  changedAt: z.iso.datetime(),
});
export type ChatMark = z.infer<typeof chatMarkSchema>;

/** Chats to read come first, each part in the order it had. */
export function toReadFirst<T extends { id: string }>(
  chats: T[],
  marks: ChatMark[],
) {
  const marked = new Set(
    marks.filter(({ toRead }) => toRead).map(({ id }) => id),
  );
  return chats
    .map((chat) => ({ ...chat, toRead: marked.has(chat.id) }))
    .sort((a, b) => Number(b.toRead) - Number(a.toRead));
}

/**
 * Tabs opened before the external agent became a chat, or before long
 * documents, drop chats they cannot read when they save. Such chats are kept
 * in a table of their own, which those tabs do not know.
 */
export const newerChat = ({ scope, turns }: AssistantChat) =>
  scope === 'external' ||
  turns.some(({ document }) => document && longDocument(document));

/** A chat's title: the start of its first question on one line. */
export function chatTitle(question: string) {
  const text = withoutPhotos(question).trim();
  if (!text && question.trim()) return 'Photo';
  // Picked text it asks about ("> " before each line) is not the question.
  const asked = text.replace(/^> .*$/gm, '').trim() || text;
  const line = asked.replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/**
 * A chat can be continued on two devices. Turns are told apart by their time;
 * of the same turn the version in `own` counts.
 */
export function mergeTurns<T extends { at: string }>(
  stored: T[],
  own: T[],
  limit: number,
): T[] {
  const known = new Set(own.map(({ at }) => at));
  const missing = stored.filter(({ at }) => !known.has(at));
  if (!missing.length) return own;
  return [...missing, ...own]
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(-limit);
}

/**
 * Newest first, at most `limit` chats and `budget` characters of JSON; the
 * least recently used chats are dropped first.
 */
export function keepNewest<T extends { updated_at: string }>(
  chats: T[],
  limit: number,
  budget: number,
) {
  const sorted = [...chats].sort((a, b) =>
    b.updated_at.localeCompare(a.updated_at),
  );
  const kept: T[] = [];
  let size = 0;
  for (const chat of sorted) {
    size += JSON.stringify(chat).length;
    // The newest chat (the one just written) is always kept.
    if (kept.length && (kept.length >= limit || size > budget)) break;
    kept.push(chat);
  }
  return kept;
}
export const keepChats = (chats: AssistantChat[]) =>
  keepNewest(chats, ASSISTANT_CHAT_LIMIT, ASSISTANT_CHAT_BUDGET);
