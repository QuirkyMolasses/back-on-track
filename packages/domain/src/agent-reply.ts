// Reads a complete reply of the model. The browser does this; the Worker only
// where the reply was not streamed, or for tabs opened before.
import {
  agentResultSchema,
  ANSWER_LIMIT,
  memoryMoves,
  projectProposals,
  type AgentRequest,
} from './agent';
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

const filled = (value: unknown) =>
  Array.isArray(value) ? value.length > 0 : Boolean(value);

/**
 * Models do not always keep to the format. What can be used is used: a reply
 * that only asks for the next step needs no text, and a long one is cut.
 */
function usable(
  value: unknown,
  { context }: Pick<AgentRequest, 'context'>,
): Record<string, unknown> | null {
  if (typeof value === 'string') return usable({ answer: value }, { context });
  if (Array.isArray(value))
    return value.length === 1 ? usable(value[0], { context }) : null;
  if (!value || typeof value !== 'object') return null;
  const reply = value as Record<string, unknown>;
  const text = (
    Array.isArray(reply.answer)
      ? reply.answer.filter((part) => typeof part === 'string').join('\n\n')
      : typeof reply.answer === 'string'
        ? reply.answer
        : ''
  ).trim();
  const goesOn =
    (context.canOpen && filled(reply.open)) ||
    (context.canSearch && (filled(reply.search) || filled(reply.read))) ||
    filled(reply.sections) ||
    (context.form && filled(reply.fields)) ||
    filled(reply.document);
  const answer = text || (goesOn ? '…' : '');
  return answer ? { ...reply, answer: answer.slice(0, ANSWER_LIMIT) } : null;
}

/**
 * Checks a reply and keeps only what this request allows. null: there is no
 * answer in it.
 */
export function readAgentReply(
  raw: string,
  body: Pick<AgentRequest, 'context' | 'steps'>,
) {
  const text = raw.trim();
  if (!text) return null;
  let value: unknown;
  try {
    value = parsed(text);
  } catch {
    // A reply that was cut off is unfinished JSON: only its answer is shown.
    const answer = answerPreview(text).trim();
    if (!answer) return null;
    return { answer: answer.slice(0, ANSWER_LIMIT), proposals: [] };
  }
  // Without anything to use, the app asks again like after an empty reply.
  const reply = usable(value, body);
  const result = reply && agentResultSchema.safeParse(reply);
  if (!result?.success) return null;
  return {
    answer: result.data.answer,
    ...(body.steps &&
      result.data.approach && { approach: result.data.approach }),
    proposals: [
      ...projectProposals(result.data.proposals, body.context.project.memory, {
        global: body.context.global.memory,
        places: body.context.memoryPlaces,
        others: body.context.otherMemory,
      }),
      ...memoryMoves(result.data.proposals, body.context).map(
        ({ action, id, revision, to }) => ({ action, id, revision, to }),
      ),
    ],
    ...(result.data.document && { document: result.data.document }),
    ...(result.data.project && { project: result.data.project }),
    ...(result.data.questions?.length && {
      questions: result.data.questions,
    }),
    ...(body.context.canSearch && {
      ...(result.data.search && { search: result.data.search }),
      ...(result.data.read?.length && { read: result.data.read }),
    }),
    ...(result.data.sections?.length && { sections: result.data.sections }),
    ...(result.data.documentTitle && {
      documentTitle: result.data.documentTitle,
    }),
    ...(body.context.models &&
      result.data.model && { model: result.data.model }),
    ...(body.context.knowledge &&
      result.data.notes?.length && { notes: result.data.notes }),
    ...(body.context.mail &&
      result.data.emails?.length && { emails: result.data.emails }),
    ...(body.context.canOpen &&
      result.data.open?.length && { open: result.data.open }),
    ...(body.context.contents &&
      result.data.brief && { brief: result.data.brief }),
    ...(body.context.work && {
      ...(result.data.wishes?.length && { wishes: result.data.wishes }),
    }),
    ...((body.context.links?.length ||
      body.context.work ||
      body.context.canApply) && {
      ...(result.data.applications?.length && {
        applications: result.data.applications,
      }),
      ...(result.data.nothingNew && { nothingNew: true }),
    }),
    ...(body.context.form &&
      result.data.fields && { fields: result.data.fields }),
    ...(body.context.form &&
      result.data.files?.length && { files: result.data.files }),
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
