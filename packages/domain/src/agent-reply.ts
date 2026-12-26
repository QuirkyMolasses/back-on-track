// Reads a complete reply of the model. The browser does this; the Worker only
// where the reply was not streamed, or for tabs opened before.
import {
  agentResultSchema,
  memoryMoves,
  projectProposals,
  type AgentRequest,
} from './agent';
import { answerPreview } from './agent-stream';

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
    value = JSON.parse(
      text.replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, ''),
    );
  } catch {
    // A reply that was cut off is unfinished JSON: only its answer is shown.
    const answer = answerPreview(text).trim();
    if (!answer) return null;
    return { answer: answer.slice(0, 24_000), proposals: [] };
  }
  const result = agentResultSchema.safeParse(value);
  if (!result.success)
    throw new Error('The assistant returned an invalid answer.');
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
    JSON.parse(
      raw
        .trim()
        .replace(/^\x60{3}(?:json)?\s*/i, '')
        .replace(/\s*\x60{3}$/, ''),
    );
    return true;
  } catch {
    return false;
  }
}
