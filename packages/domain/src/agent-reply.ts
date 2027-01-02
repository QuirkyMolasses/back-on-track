// Reads a complete reply of the model.
import type { z } from 'zod';
import { agentResultSchema, ANSWER_LIMIT, type AgentRequest } from './agent';
import { answerPreview, replyForm } from './agent-stream';

/** The form in a reply, also with a fence or words around it. */
function parsed(text: string): unknown {
  try {
    return JSON.parse(
      text.replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, ''),
    );
  } catch (error) {
    const form = replyForm(text);
    if (!form) throw error;
    return JSON.parse(form);
  }
}

type Result = z.infer<typeof agentResultSchema>;
type Request = Pick<AgentRequest, 'context' | 'steps'>;
/**
 * What a reply may bring besides its answer. The one place that
 * says when a field counts and whether the work goes on with it. A new field
 * of agentResultSchema does not compile until it is entered here.
 */
const FIELDS: Record<
  Exclude<keyof Result, 'answer'>,
  {
    /** Whether this request allows it; always when left out. */
    when?: (request: Request) => unknown;
    /** Enough for a reply, also without an answer. */
    step?: true | ((request: Request) => unknown);
  }
> = {
  approach: { when: ({ steps }) => steps },
  open: { when: ({ context }) => context.canOpen, step: true },
  search: { when: ({ context }) => context.canSearch, step: true },
  read: { when: ({ context }) => context.canSearch, step: true },
  stop: { when: ({ context }) => context.untilStopped },
  sections: { step: true },
  documentTitle: {},
  document: { step: true },
  project: {},
  questions: {},
  model: { when: ({ context }) => context.models, step: true },
  effort: { when: ({ context }) => context.models, step: true },
  subagents: { when: ({ context }) => context.canDelegate, step: true },
  stopSubagents: { when: ({ context }) => context.crew, step: true },
  checkAfter: {
    when: ({ context }) => context.crew || context.canDelegate,
    // Waiting is a step only while there is someone to wait for.
    step: ({ context }) => context.crew,
  },
  notes: {
    when: ({ context }) => context.memory && context.memory.form !== 'read',
  },
  emails: { when: ({ context }) => context.mail },
  reminders: { when: ({ context }) => context.reminders },
  brief: { when: ({ context }) => context.contents },
  wishes: { when: ({ context }) => context.work },
  applications: { when: offersAllowed },
  nothingNew: { when: offersAllowed },
  fields: { when: ({ context }) => context.form, step: true },
  files: { when: ({ context }) => context.form },
  move: { when: ({ context }) => context.path, step: true },
  edits: { when: ({ context }) => context.design, step: true },
  leaveOut: { when: ({ context }) => context.design, step: true },
};
function offersAllowed({ context }: Request) {
  return context.links?.length || context.work || context.canApply;
}

const filled = (value: unknown) =>
  Array.isArray(value) ? value.length > 0 : Boolean(value);
/** The fields of a reply that hold something this request allows. */
const allowed = (reply: Record<string, unknown>, request: Request) =>
  Object.entries(FIELDS).filter(
    ([name, { when }]) => filled(reply[name]) && (!when || when(request)),
  );

/**
 * Models do not always keep to the format. What can be used is used: a reply
 * that only asks for the next step needs no text, and a long one is cut.
 */
function usable(
  value: unknown,
  request: Request,
): Record<string, unknown> | null {
  if (typeof value === 'string') return usable({ answer: value }, request);
  if (Array.isArray(value))
    return value.length === 1 ? usable(value[0], request) : null;
  if (!value || typeof value !== 'object') return null;
  const reply = value as Record<string, unknown>;
  const text = (
    Array.isArray(reply.answer)
      ? reply.answer.filter((part) => typeof part === 'string').join('\n\n')
      : typeof reply.answer === 'string'
        ? reply.answer
        : ''
  ).trim();
  const goesOn = allowed(reply, request).some(([, { step }]) =>
    typeof step === 'function' ? step(request) : step,
  );
  const answer = text || (goesOn ? '…' : '');
  return answer ? { ...reply, answer: answer.slice(0, ANSWER_LIMIT) } : null;
}

/**
 * Checks a reply and keeps only what this request allows. null: there is no
 * answer in it.
 */
export function readAgentReply(raw: string, body: Request) {
  const text = raw.trim();
  if (!text) return null;
  let value: unknown;
  try {
    value = parsed(text);
  } catch {
    // A reply that was cut off is unfinished JSON: only its answer is shown.
    const answer = answerPreview(text).trim();
    if (!answer) return null;
    return { answer: answer.slice(0, ANSWER_LIMIT) };
  }
  // Without anything to use, the app asks again like after an empty reply.
  const reply = usable(value, body);
  const result = reply && agentResultSchema.safeParse(reply);
  if (!result?.success) return null;
  return {
    answer: result.data.answer,
    ...(Object.fromEntries(
      allowed(result.data, body).map(([name]) => [
        name,
        result.data[name as keyof typeof FIELDS],
      ]),
    ) as Partial<Pick<Result, keyof typeof FIELDS>>),
  };
}

/** Whether a reply arrived up to its end, however the stream ended. */
export function wholeReply(raw: string) {
  try {
    parsed(raw.trim());
    return true;
  } catch {
    return false;
  }
}
