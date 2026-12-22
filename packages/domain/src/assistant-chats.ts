// Recorded assistant chats. They live in the account's encrypted vault like
// all other content: encrypted in the browser with the account key, which
// only the account's encryption password unlocks.
import { z } from 'zod';
import { agentScopeSchema } from './agent';
import { agentDocumentSchema } from './agent-document';

/** Stored chat history is kept under this serialized size (oldest go first). */
export const ASSISTANT_CHAT_BUDGET = 3_000_000;
export const ASSISTANT_CHAT_LIMIT = 200;
export const ASSISTANT_CHAT_TURNS = 100;

export const assistantChatTurnSchema = z
  .object({
    question: z.string().max(20_000),
    answer: z.string().max(24_000),
    sources: z.array(z.string().max(1_000)).max(100),
    at: z.string().datetime(),
    document: agentDocumentSchema.optional(),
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

/** A chat's title: the start of its first question on one line. */
export function chatTitle(question: string) {
  const line = question.replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/**
 * Newest first, at most ASSISTANT_CHAT_LIMIT chats and ASSISTANT_CHAT_BUDGET
 * characters of JSON; the least recently used chats are dropped first.
 */
export function keepChats(chats: AssistantChat[]) {
  const sorted = [...chats].sort((a, b) =>
    b.updated_at.localeCompare(a.updated_at),
  );
  const kept: AssistantChat[] = [];
  let size = 0;
  for (const chat of sorted) {
    size += JSON.stringify(chat).length;
    // The newest chat (the one just written) is always kept.
    if (
      kept.length &&
      (kept.length >= ASSISTANT_CHAT_LIMIT || size > ASSISTANT_CHAT_BUDGET)
    )
      break;
    kept.push(chat);
  }
  return kept;
}
