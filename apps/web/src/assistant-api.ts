import { errorText } from './ui';
import { z } from 'zod';
import {
  assistantTranscriptSchema,
  type AssistantOutbound,
  ASSISTANT_CLIENT_TIMEOUT,
} from '../../../packages/domain/src/assistant';
import {
  externalStatusSchema,
  readStreamLine,
  type ExternalRequest,
} from '../../../packages/domain/src/external-agent';
import {
  readAgentReply,
  wholeReply,
} from '../../../packages/domain/src/agent-reply';
import type { StepLog } from '../../../packages/domain/src/agent-steps';
import { CONTEXT_BUDGET, fitContext } from './context-budget';
import type { ModelChoice, Usage } from './paid-models';
import { accountAccessToken } from './api-transport';
import {
  AGENT_STREAM_TYPE,
  answerPreview,
  EMPTY_REPLY,
  agentStreamEventSchema,
} from '../../../packages/domain/src/agent-stream';
import {
  AGENT_MAX_TOKENS,
  AGENT_PROMPT,
  agentResultSchema,
  memoryMoves,
  projectProposals,
  type AgentContext,
  type AgentRequest,
} from '../../../packages/domain/src/agent';
import {
  readAgentSettings,
  readPrepromptForSend,
  recordAssistantRequest,
} from './assistant-store';

async function readReply(response: Response): Promise<unknown> {
  const reply: unknown = await response.json().catch(() => null);
  if (response.ok && reply) return reply;
  if (reply && typeof reply === 'object' && 'error' in reply)
    throw new Error(String(reply.error));
  throw new Error('The assistant backend is unavailable.');
}

export const assistantModelsSchema = z.object({
  agent: z.string(),
  agentChoices: z.array(z.string()).catch([]),
  chat: z.string(),
  course: z.string(),
});
export type AssistantModels = z.infer<typeof assistantModelsSchema>;

/** The models configured on the server, for the settings view. */
export async function assistantModels(account: string, signal: AbortSignal) {
  const token = await accountAccessToken(account);
  const reply = await readReply(
    await fetch('/api/assistant', {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    }),
  );
  const parsed = z.object({ models: assistantModelsSchema }).safeParse(reply);
  return parsed.success ? parsed.data.models : null;
}
export async function checkAssistant(account: string, signal: AbortSignal) {
  const token = await accountAccessToken(account);
  const reply = await readReply(
    await fetch('/api/assistant', {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    }),
  );
  if (!(
    typeof reply === 'object' &&
    reply &&
    'available' in reply &&
    reply.available === true
  ))
    throw new Error('The assistant backend is unavailable.');
}

async function sendRecordedRequest(
  account: string,
  key: CryptoKey,
  token: string,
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
  const paths = {
    question: '/api/assistant',
    transcription: '/api/assistant/transcription',
    speech: '/api/assistant/speech',
    course: '/api/assistant/course',
    agent: '/api/assistant/agent',
  };
  return fetch(paths[request.kind], {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body,
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([
      signal,
      // Model replies may take minutes for long messages; the server
      // enforces the real limits and reports them.
      AbortSignal.timeout(
        request.kind === 'transcription' || request.kind === 'speech'
          ? 65_000
          : ASSISTANT_CLIENT_TIMEOUT,
      ),
    ]),
  });
}

export async function transcribeAssistantRecording(
  account: string,
  key: CryptoKey,
  wav: string,
  signal: AbortSignal,
) {
  const token = await accountAccessToken(account);
  const result = await sendRecordedRequest(
    account,
    key,
    token,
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
  const token = await accountAccessToken(account);
  const result = await sendRecordedRequest(
    account,
    key,
    token,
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
  /** A chat cut off from the account has its own instructions and models. */
  own?: { instructions: string; models: ModelChoice },
) {
  steps?.next();
  const [token, instructions, settings] = await Promise.all([
    accountAccessToken(account),
    own ? own.instructions : readPrepromptForSend(account, key),
    readAgentSettings(account, key),
  ]);
  let context = fitContext(wanted, budget);
  const ask = async (maxTokens: number) => {
    signal.throwIfAborted();
    const size = JSON.stringify(context).length + instructions.length + 20_000;
    const model = own ? own.models.model(size, maxTokens) : settings.model;
    const response = await sendRecordedRequest(
      account,
      key,
      token,
      {
        kind: 'agent',
        system: own ? AGENT_PROMPT : settings.systemPrompt,
        instructions,
        task,
        context,
        store: false,
        max_tokens: maxTokens,
        ...(model && { model }),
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
    return agentResultSchema.parse(
      response.ok &&
        response.headers.get('content-type')?.includes(AGENT_STREAM_TYPE)
        ? await readAgentStream(response, onText, steps)
        : response.ok &&
            response.body &&
            response.headers.get('content-type')?.includes('text/event-stream')
          ? await readModelStream(
              response.body,
              { context, ...(steps && { steps: true as const }) },
              signal,
              onText,
              steps,
              (usage, answered) => own?.models.charge(usage, size, answered),
            )
          : await readReply(response),
    );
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
    answer: result.answer,
    proposals: projectProposals(result.proposals, context.project.memory, {
      global: context.global.memory,
      places: context.memoryPlaces,
      others: context.otherMemory,
    }),
    moves: memoryMoves(result.proposals, context),
    document: result.document,
    project: result.project,
    questions: result.questions ?? [],
    search: result.search,
    read: result.read,
    applications: result.applications ?? [],
    nothingNew: result.nothingNew ?? false,
    open: result.open,
    brief: result.brief,
    emails: result.emails ?? [],
    wishes: result.wishes ?? [],
    fields: result.fields ?? [],
    files: result.files ?? [],
    notes: result.notes ?? [],
    sections: result.sections ?? [],
    documentTitle: result.documentTitle,
    model: result.model,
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
    const text = answerPreview(raw).slice(0, 24_000);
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
    signal.throwIfAborted();
    if (raw.length > 200_000) throw error;
    problem = errorText(error);
  }
  signal.throwIfAborted();
  if (raw || usage) used?.(usage, raw.length);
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
export async function externalStatus(account: string, signal: AbortSignal) {
  const token = await accountAccessToken(account);
  return externalStatusSchema.parse(
    await readReply(
      await fetch('/api/assistant/external', {
        headers: { Authorization: `Bearer ${token}` },
        cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      }),
    ),
  );
}

/**
 * Runs one step of the external agent; `onText` gets the reply so far. `cut`:
 * it hit the length limit or the connection broke off.
 */
export async function runExternalStep(
  account: string,
  request: ExternalRequest,
  signal: AbortSignal,
  onText: (text: string) => void,
) {
  const token = await accountAccessToken(account);
  const response = await fetch('/api/assistant/external', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(request),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(ASSISTANT_CLIENT_TIMEOUT),
    ]),
  });
  if (!response.ok || !response.body)
    throw new ExternalError(
      await readReply(response).then(
        () => 'The assistant backend is unavailable.',
        (error: Error) => error.message,
      ),
      response.status,
    );
  let text = '';
  let finish: string | null = null;
  let usage: { input: number; output: number; cost: number | null } | null =
    null;
  let problem = '';
  try {
    for await (const line of streamLines(response.body)) {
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
      if (piece.text) {
        text += piece.text;
        onText(text);
      }
    }
  } catch (error) {
    signal.throwIfAborted();
    problem = errorText(error);
  }
  // A connection that broke off keeps what arrived; the agent goes on there.
  if (!text && (problem || !finish))
    throw new ExternalError(
      /budget/i.test(problem)
        ? 'The credit for external models is used up or not set up.'
        : 'The assistant reply was interrupted.',
      /budget/i.test(problem) ? 402 : 502,
    );
  return { text, usage, cut: finish !== 'stop' };
}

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
