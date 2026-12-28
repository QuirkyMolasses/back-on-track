import { errorText } from './ui';
import { z } from 'zod';
import {
  assistantTranscriptSchema,
  type AssistantOutbound,
  ASSISTANT_CLIENT_TIMEOUT,
} from '../../../packages/domain/src/assistant';
import { readStreamLine } from '../../../packages/domain/src/external-agent';
import {
  readAgentReply,
  wholeReply,
} from '../../../packages/domain/src/agent-reply';
import type { StepLog } from '../../../packages/domain/src/agent-steps';
import { CONTEXT_BUDGET, fitContext } from './context-budget';
import type { ModelChoice, Usage } from './paid-models';
import { externalModelStatus, serve, serviceModels } from './ai-services';
import { picked } from './model-pick';
import { isPrivatemode } from '../../../packages/domain/src/ai-connection';
import { effortSchema } from '../../../packages/domain/src/paid-models';
import { countUsage } from './model-usage';
import { paced } from './pace';
import {
  AGENT_STREAM_TYPE,
  answerPreview,
  EMPTY_REPLY,
  agentStreamEventSchema,
} from '../../../packages/domain/src/agent-stream';
import {
  AGENT_MAX_TOKENS,
  AGENT_PROMPT,
  ANSWER_LIMIT,
  agentResultSchema,
  type AgentContext,
  type AgentRequest,
} from '../../../packages/domain/src/agent';
import {
  readAgentSettings,
  readPrepromptForSend,
  recordAssistantRequest,
} from './assistant-store';

import { isDown, ServiceDown } from './service-down';

async function readReply(response: Response): Promise<unknown> {
  const reply: unknown = await response.json().catch(() => null);
  if (response.ok && reply) return reply;
  if (reply && typeof reply === 'object' && 'error' in reply)
    throw new (isDown(response.status) ? ServiceDown : Error)(
      String(reply.error),
    );
  throw new ServiceDown('The assistant backend is unavailable.');
}

export const assistantModelsSchema = z.object({
  agent: z.string(),
  agentChoices: z.array(z.string()).catch([]),
  chat: z.string(),
  course: z.string(),
});
export type AssistantModels = z.infer<typeof assistantModelsSchema>;

/** The models of the saved key, for the settings view. */
export const assistantModels = (account: string): Promise<AssistantModels> =>
  serviceModels(account);

async function sendRecordedRequest(
  account: string,
  key: CryptoKey,
  request: AssistantOutbound,
  signal: AbortSignal,
  onSending?: () => void,
) {
  signal.throwIfAborted();
  const body = JSON.stringify(
    await recordAssistantRequest(account, key, request),
  );
  signal.throwIfAborted();
  onSending?.();
  return serve(
    account,
    JSON.parse(body) as AssistantOutbound,
    AbortSignal.any([
      signal,
      // Model replies may take minutes for long messages; the real limits
      // are in ai-service.ts.
      AbortSignal.timeout(
        request.kind === 'transcription' || request.kind === 'speech'
          ? 65_000
          : ASSISTANT_CLIENT_TIMEOUT,
      ),
    ]),
  ).catch((error: unknown) => {
    signal.throwIfAborted();
    throw new ServiceDown(errorText(error));
  });
}

export async function transcribeAssistantRecording(
  account: string,
  key: CryptoKey,
  wav: string,
  signal: AbortSignal,
) {
  const result = await sendRecordedRequest(
    account,
    key,
    {
      kind: 'transcription',
      file: { data: wav, name: 'recording.wav', type: 'audio/wav' },
    },
    signal,
  );
  return assistantTranscriptSchema.parse(await readReply(result)).text;
}

export async function synthesizeAssistantReply(
  account: string,
  key: CryptoKey,
  input: string,
  signal: AbortSignal,
) {
  const result = await sendRecordedRequest(
    account,
    key,
    { kind: 'speech', input },
    signal,
  );
  if (!result.ok) await readReply(result);
  if (!result.headers.get('content-type')?.startsWith('audio/'))
    throw new Error('The assistant did not return playable audio.');
  return result.blob();
}

/** The reply length that was needed last, so it is not found out each time. */
let roomNeeded = 0;

/**
 * Asks again when the model sent nothing. Its hidden thoughts count towards
 * the reply length, so a long task can use it up before the answer begins;
 * the next attempt then gets more room.
 */
export async function withoutEmptyReplies<T>(
  ask: (maxTokens: number) => Promise<T>,
  configured: number,
  signal: AbortSignal,
  onRetry?: () => void,
): Promise<T> {
  let room = Math.max(configured, roomNeeded);
  let empty: Error | null = null;
  let brokeOff = false;
  for (let attempt = 1; ; attempt++)
    try {
      const result = await ask(room);
      if (room > configured) roomNeeded = room;
      return result;
    } catch (error) {
      signal.throwIfAborted();
      const message = error instanceof Error ? error.message : '';
      // A connection that broke off once usually holds the next time.
      if (message === EMPTY_REPLY.INTERRUPTED && !brokeOff) {
        brokeOff = true;
        onRetry?.();
        continue;
      }
      const noRoom = message === EMPTY_REPLY.NO_ROOM;
      if (!noRoom && message !== EMPTY_REPLY.EMPTY) {
        // More room did not fit the model: the first reason is the useful one.
        if (room > configured) roomNeeded = 0;
        // The remembered length leaves too little room for this question.
        if (!empty && room > configured && /too long/i.test(message)) {
          room = configured;
          continue;
        }
        throw empty ?? error;
      }
      empty = error as Error;
      if (attempt === 3 || (noRoom && room >= AGENT_MAX_TOKENS.max))
        throw error;
      if (noRoom) room = Math.min(room * 2, AGENT_MAX_TOKENS.max);
      onRetry?.();
    }
}

/** Characters of context the model has taken so far. */
let budget: number = CONTEXT_BUDGET.start;

export async function runAgent(
  account: string,
  key: CryptoKey,
  task: string,
  wanted: AgentContext,
  signal: AbortSignal,
  /** Called once the encrypted request is recorded and leaves the browser. */
  onSending?: () => void,
  /** Receives the answer so far while the model writes it (streaming). */
  onText?: (text: string) => void,
  /** Notes the agent's approach and repeated requests for the user. */
  steps?: StepLog,
  /** A chat cut off from the account has its own instructions and model. */
  own?: ModelChoice,
) {
  steps?.next();
  const [instructions, settings] = await Promise.all([
    own ? own.instructions : readPrepromptForSend(account, key),
    readAgentSettings(account, key),
  ]);
  const place = wanted.memoryPlaces?.current ?? 'personal';
  // Picked for this place: no other model takes over if it fails.
  const chosen = picked('model', account, place);
  const sealed = isPrivatemode(chosen) ? chosen : null;
  const effort =
    own?.effort ??
    (sealed
      ? effortSchema.safeParse(picked('effort', account, place)).data
      : undefined);
  let context = fitContext(wanted, budget);
  const ask = async (maxTokens: number) => {
    signal.throwIfAborted();
    const size = JSON.stringify(context).length + instructions.length + 20_000;
    const paid = sealed ? undefined : own?.model(size, maxTokens);
    const model = sealed ?? paid ?? settings.model;
    // The free models have KIT's limits, the others the credit.
    const free = !sealed && !paid;
    if (free) await paced(account, size, signal);
    let counted = false;
    const count = (usage: Usage | null, answered: number) => {
      if (counted) return;
      counted = true;
      // What Privatemode answers does not use up KIT's limits.
      if (sealed) return;
      // Without KIT's numbers: about three characters are one token.
      const tokens = usage
        ? usage.input + usage.output
        : Math.ceil((size + answered) / 3);
      const cost = own?.charge(usage, size, answered) ?? 0;
      countUsage(account, { tokens, cost: free ? 0 : cost });
    };
    const response = await sendRecordedRequest(
      account,
      key,
      {
        kind: 'agent',
        system: own ? AGENT_PROMPT : settings.systemPrompt,
        instructions,
        task,
        context,
        store: false,
        max_tokens: maxTokens,
        ...(model && { model }),
        ...(effort && { effort }),
        ...(onText &&
          settings.stream && {
            stream: true as const,
            raw: true as const,
          }),
        ...(steps && { steps: true as const }),
      },
      signal,
      onSending,
    );
    if (!response.ok) await readReply(response);
    try {
      return agentResultSchema.parse(
        response.ok &&
          response.headers.get('content-type')?.includes(AGENT_STREAM_TYPE)
          ? await readAgentStream(response, onText, steps)
          : response.ok &&
              response.body &&
              response.headers
                .get('content-type')
                ?.includes('text/event-stream')
            ? await readModelStream(
                response.body,
                { context, ...(steps && { steps: true as const }) },
                signal,
                onText,
                steps,
                count,
              )
            : await readReply(response),
      );
    } finally {
      // Also when it was stopped or broke off: KIT counts it all the same.
      count(null, 0);
    }
  };
  let result;
  for (;;)
    try {
      result = await withoutEmptyReplies(ask, settings.maxTokens, signal, () =>
        steps?.add('retry'),
      );
      break;
    } catch (error) {
      signal.throwIfAborted();
      // The model holds less than expected: leave out more, also next time.
      if (
        !(error instanceof Error && /too long for the/.test(error.message)) ||
        budget <= CONTEXT_BUDGET.least
      )
        throw error;
      budget = Math.max(CONTEXT_BUDGET.least, budget / 2);
      context = fitContext(wanted, budget);
      steps?.add('trimmed');
    }
  if (result.approach) steps?.thought(result.approach);
  return {
    ...result,
    // Lists that every caller may go through.
    questions: result.questions ?? [],
    applications: result.applications ?? [],
    emails: result.emails ?? [],
    wishes: result.wishes ?? [],
    fields: result.fields ?? [],
    files: result.files ?? [],
    notes: result.notes ?? [],
    sections: result.sections ?? [],
    nothingNew: result.nothingNew ?? false,
  };
}

/** Reads the model's own stream, reporting the visible answer as it grows. */
export async function readModelStream(
  body: ReadableStream<Uint8Array>,
  request: Pick<AgentRequest, 'context' | 'steps'>,
  signal: AbortSignal,
  onText?: (text: string) => void,
  steps?: StepLog,
  used?: (usage: Usage | null, answered: number) => void,
) {
  let raw = '';
  let usage: Usage | null = null;
  let shown = '';
  let finish: string | null = null;
  let ended = false;
  let problem = '';
  let previewed = 0;
  const preview = () => {
    if (!shown) steps?.thought(answerPreview(raw, 'approach'));
    const text = answerPreview(raw).slice(0, ANSWER_LIMIT);
    if (text !== shown) onText?.((shown = text));
  };
  try {
    for await (const line of streamLines(body)) {
      if (/^data:\s*\[DONE\]/.test(line)) ended = true;
      const piece = readStreamLine(line);
      if (!piece) continue;
      if (piece.error) {
        problem = piece.error;
        break;
      }
      finish = piece.finish ?? finish;
      if (piece.usage)
        usage = {
          input: piece.usage.prompt_tokens ?? 0,
          output: piece.usage.completion_tokens ?? 0,
          cost: piece.usage.cost ?? null,
        };
      if (!piece.text) continue;
      raw += piece.text;
      if (raw.length > 200_000)
        throw new Error('The assistant reply was too long.');
      // The preview reads the whole reply again, so not for every word.
      if (Date.now() - previewed < 100) continue;
      previewed = Date.now();
      preview();
    }
  } catch (error) {
    if (signal.aborted) used?.(usage, raw.length);
    signal.throwIfAborted();
    if (raw.length > 200_000) throw error;
    problem = errorText(error);
  }
  if (raw || usage) used?.(usage, raw.length);
  signal.throwIfAborted();
  if (/budget/i.test(problem))
    throw new Error('The credit for external models is used up or not set up.');
  if ((problem || (!finish && !ended)) && !wholeReply(raw))
    throw new Error(EMPTY_REPLY.INTERRUPTED);
  preview();
  const result = readAgentReply(raw, request);
  if (!result)
    throw new Error(
      finish === 'length' ? EMPTY_REPLY.NO_ROOM : EMPTY_REPLY.EMPTY,
    );
  return result;
}

/** Reads a streamed reply, reporting the visible answer as it grows. */
async function readAgentStream(
  response: Response,
  onText?: (text: string) => void,
  steps?: StepLog,
) {
  const reader = response
    .body!.pipeThrough(new TextDecoderStream())
    .getReader();
  let pending = '';
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (value) pending += value;
    const lines = pending.split('\n');
    pending = done ? '' : (lines.pop() ?? '');
    for (const line of lines) {
      if (!line.trim()) continue;
      const event = agentStreamEventSchema.parse(JSON.parse(line));
      if (event.type === 'error') throw new Error(event.error);
      // Checked by the caller; a field listed here would be easy to forget.
      if (event.type === 'done') return event;
      if (event.type === 'thought') {
        steps?.thought(event.text);
        continue;
      }
      text = event.type === 'text' ? text + event.text : event.text;
      onText?.(text);
    }
    if (done) throw new Error('The assistant reply was interrupted.');
  }
}

/** A refused external step; `status` 402 means no credit. */
export class ExternalError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The external agent's models and remaining credit. */
export const externalStatus = externalModelStatus;

async function* streamLines(body: ReadableStream<Uint8Array>) {
  const reader = body
    .pipeThrough(new TextDecoderStream() as never)
    .getReader() as ReadableStreamDefaultReader<string>;
  let pending = '';
  for (;;) {
    const { done, value } = await reader.read();
    pending += value ?? '';
    const lines = pending.split('\n');
    pending = done ? '' : lines.pop()!;
    for (const line of lines) if (line.trim()) yield line;
    if (done) return;
  }
}
