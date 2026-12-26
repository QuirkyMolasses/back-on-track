import { z } from 'zod';

/**
 * Streamed agent replies arrive as newline-delimited JSON events:
 * `text` appends to the visible answer, `reset` replaces it, `done` carries
 * the checked final result, and `error` ends the stream with a message.
 */
export const AGENT_STREAM_TYPE = 'application/x-ndjson';

/**
 * Why a reply had no text. The browser recognizes these and asks again by
 * itself, after `NO_ROOM` with a longer reply allowed.
 */
export const EMPTY_REPLY = {
  NO_ROOM:
    'The assistant used up its reply length before it wrote an answer. Ask for less at once, or raise the reply length in the assistant settings.',
  EMPTY: 'The assistant returned an empty reply. Please try again.',
  /** It broke off; asked again once. */
  INTERRUPTED: 'The assistant reply was interrupted.',
} as const;

export const agentStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('reset'), text: z.string() }),
  /** The agent's note on its approach so far; only sent when asked for. */
  z.object({ type: z.literal('thought'), text: z.string() }),
  z.object({
    type: z.literal('done'),
    answer: z.string(),
    approach: z.unknown().optional(),
    proposals: z.array(z.unknown()),
    document: z.unknown().optional(),
    project: z.unknown().optional(),
    questions: z.unknown().optional(),
    search: z.unknown().optional(),
    read: z.unknown().optional(),
    applications: z.unknown().optional(),
    nothingNew: z.unknown().optional(),
    open: z.unknown().optional(),
    brief: z.unknown().optional(),
    emails: z.unknown().optional(),
    wishes: z.unknown().optional(),
    fields: z.unknown().optional(),
    files: z.unknown().optional(),
    notes: z.unknown().optional(),
    sections: z.unknown().optional(),
    documentTitle: z.unknown().optional(),
    model: z.unknown().optional(),
  }),
  z.object({ type: z.literal('error'), error: z.string() }),
]);
export type AgentStreamEvent = z.infer<typeof agentStreamEventSchema>;

const escapes: Record<string, string> = {
  n: '\n',
  t: '\t',
  r: '\r',
  b: '\b',
  f: '\f',
};

const FORM =
  /(?:^|\n)[ \t]*(?:`{3}(?:json)?\s*)?(\{\s*"(?:approach|answer|open|search|read|proposals)"\s*:)/i;

/**
 * The JSON object of a reply, without a fence or words around it: some models
 * write a sentence before or after it. It may be unfinished. Null: only text.
 */
export function replyForm(raw: string): string | null {
  const found = FORM.exec(raw);
  if (!found) return null;
  const form = raw.slice(found.index + found[0].length - found[1]!.length);
  let depth = 0;
  let quoted = false;
  for (let index = 0; index < form.length; index++) {
    const char = form[index];
    if (quoted) {
      if (char === '\\') index++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return form.slice(0, index + 1);
  }
  return form;
}

/**
 * The part of the answer that can already be shown, given the reply text so
 * far. The model returns `{"answer": "...", "proposals": [...]}`, possibly in
 * a ```json fence, or plain text. The result only grows as text arrives.
 */
export function answerPreview(
  raw: string,
  field: 'answer' | 'approach' = 'answer',
): string {
  const start = raw.trimStart();
  // Still possibly the start of a ```json fence: wait for more text.
  if (/^(?:`{1,3}(?:j(?:s(?:o(?:n)?)?)?)?)?$/i.test(start)) return '';
  const body = start.replace(/^`{3}(?:json)?\s*/i, '');
  if (!body) return '';
  if (!body.startsWith('{')) {
    const form = replyForm(body);
    if (form) return answerPreview(form, field);
    return field === 'answer' ? body : '';
  }
  const key = (
    field === 'answer' ? /"answer"\s*:\s*"/ : /"approach"\s*:\s*"/
  ).exec(body);
  if (!key) return '';
  let text = '';
  let index = key.index + key[0].length;
  while (index < body.length) {
    const char = body[index]!;
    if (char === '"') break;
    if (char !== '\\') {
      text += char;
      index += 1;
      continue;
    }
    const escaped = body[index + 1];
    if (escaped === undefined) break;
    if (escaped === 'u') {
      const hex = body.slice(index + 2, index + 6);
      if (!/^[0-9a-f]{4}$/i.test(hex)) break;
      text += String.fromCharCode(Number.parseInt(hex, 16));
      index += 6;
      continue;
    }
    text += escapes[escaped] ?? escaped;
    index += 2;
  }
  return text;
}
