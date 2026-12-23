import { z } from 'zod';

/**
 * Streamed agent replies arrive as newline-delimited JSON events:
 * `text` appends to the visible answer, `reset` replaces it, `done` carries
 * the checked final result, and `error` ends the stream with a message.
 */
export const AGENT_STREAM_TYPE = 'application/x-ndjson';

export const agentStreamEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('reset'), text: z.string() }),
  z.object({
    type: z.literal('done'),
    answer: z.string(),
    proposals: z.array(z.unknown()),
    document: z.unknown().optional(),
    project: z.unknown().optional(),
    questions: z.unknown().optional(),
    search: z.unknown().optional(),
    applications: z.unknown().optional(),
    nothingNew: z.unknown().optional(),
    fields: z.unknown().optional(),
    subtasks: z.unknown().optional(),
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

/**
 * The part of the answer that can already be shown, given the reply text so
 * far. The model returns `{"answer": "...", "proposals": [...]}`, possibly in
 * a ```json fence, or plain text. The result only grows as text arrives.
 */
export function answerPreview(raw: string): string {
  const start = raw.trimStart();
  // Still possibly the start of a ```json fence: wait for more text.
  if (/^(?:`{1,3}(?:j(?:s(?:o(?:n)?)?)?)?)?$/i.test(start)) return '';
  const body = start.replace(/^`{3}(?:json)?\s*/i, '');
  if (!body) return '';
  if (!body.startsWith('{')) return body;
  const key = /"answer"\s*:\s*"/.exec(body);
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
