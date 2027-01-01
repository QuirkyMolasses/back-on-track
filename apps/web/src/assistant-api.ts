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
import type { ModelChoice } from './chat-models';
import type { OrderRequest } from './handover';
import type {
  RequestMeasure,
  Usage,
} from '../../../packages/domain/src/measure';
import {
  readTold,
  requestParts,
  rulesFor,
} from '../../../packages/domain/src/ai-service';
import { serve, serviceModels } from './ai-services';
import { countUsage } from './model-usage';
import { paced } from './pace';
import {
  answerPreview,
  EMPTY_REPLY,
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
  // Photos are kept once already and would fill the record of requests.
  const { images, ...rest } = request as AgentRequest;
  const body = JSON.stringify({
    ...(await recordAssistantRequest(account, key, rest)),
    ...(images && { images }),
  });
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
  onRetry?: (reason: string) => void,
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
        onRetry?.(message);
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
      onRetry?.(message);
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
  options: {
    /** Called once the encrypted request is recorded and leaves the browser. */
    onSending?: () => void;
    /** Receives the answer so far while the model writes it (streaming). */
    onText?: (text: string) => void;
    /** Notes the agent's approach and repeated requests for the user. */
    steps?: StepLog;
    /** The models of its place or of a longer work. */
    models: ModelChoice;
    /** Photos of the messages; a model that reads none does not get them. */
    photos?: string[];
    /** Puts it in an order the service can reuse. */
    order?: OrderRequest;
    /**
     * Asked before a request is sent, with the characters it has and the most
     * tokens of its answer. Throws to prevent it; else called when it is over.
     */
    allow?: (model: string, characters: number, tokens: number) => () => void;
    /** Told what each request took. */
    measure?: (entry: Omit<RequestMeasure, 'who'>) => void;
  },
) {
  const {
    onSending,
    onText,
    steps,
    models,
    photos = [],
    measure,
    order,
    allow,
  } = options;
  steps?.next();
  const [instructions, settings] = await Promise.all([
    models.instructions ?? readPrepromptForSend(account, key),
    readAgentSettings(account, key),
  ]);
  let context = fitContext(wanted, budget);
  const ask = async (maxTokens: number) => {
    signal.throwIfAborted();
    const size = JSON.stringify(context).length + instructions.length + 20_000;
    // About what a photo counts for a model.
    const looks = photos.length * 5_000;
    const { model, by, effort } = models.next(size + looks, maxTokens);
    // The free models have KIT's limits, those of companies the credit, and
    // other services neither.
    const release = allow?.(models.now(), size + looks, maxTokens);
    const asked = performance.now();
    if (by === 'kit')
      await paced(account, size + looks, signal).catch((error: unknown) => {
        release?.();
        throw error;
      });
    const begun = performance.now();
    /** What the service said, and how much it wrote. */
    let said: Usage | null = null;
    let wrote = 0;
    let tries = 1;
    /** The service took it: from here on it is paid for. */
    let taken = false;
    let counted = false;
    const count = (usage: Usage | null, answered: number) => {
      if (counted) return;
      counted = true;
      said = usage;
      wrote = answered;
      if (by !== 'kit' && by !== 'company') return;
      // Without KIT's numbers: about three characters are one token.
      const tokens = usage
        ? usage.input + usage.output
        : Math.ceil((size + answered) / 3);
      const cost = by === 'company' ? models.charge(usage, size, answered) : 0;
      countUsage(account, { tokens, cost });
    };
    const plain: AgentRequest = {
      kind: 'agent',
      system: models.instructions ? AGENT_PROMPT : settings.systemPrompt,
      instructions,
      task,
      context,
      store: false,
      max_tokens: maxTokens,
      ...(model && { model }),
      ...(effort && { effort }),
      ...(photos.length && models.sees() && { images: photos }),
      ...(onText && settings.stream && { stream: true as const }),
      ...(steps && { steps: true as const }),
    };
    const request = order
      ? { ...plain, order: order(rulesFor(plain), context) }
      : plain;
    const note = (failed?: string) => {
      release?.();
      const parts = requestParts(request);
      const all = Object.values(parts).reduce((sum, part) => sum + part, 0);
      const { ms, held } = {
        ms: Math.round(performance.now() - begun),
        held: Math.round(begun - asked),
      };
      measure?.({
        ...{ model: models.now(), ms, held, tries, parts },
        ...(effort && { effort }),
        usage: said ?? {
          // About three characters are one token; photos count by their number.
          input:
            taken || signal.aborted
              ? Math.ceil((all - (parts.photos ?? 0) + looks) / 3)
              : 0,
          output: Math.ceil(wrote / 3),
          ...{ cached: null, thinking: null, cost: null },
        },
        ...(!said && { estimated: true as const }),
        ...(failed !== undefined && { failed: failed.slice(0, 300) }),
      });
    };
    try {
      const response = await sendRecordedRequest(
        ...([account, key, request, signal, onSending] as const),
      );
      const known = readTold(response);
      tries = known.tries;
      if (known.usage) count(known.usage, 0);
      if (!response.ok) await readReply(response);
      taken = true;
      const result = agentResultSchema.parse(
        response.ok &&
          response.body &&
          response.headers.get('content-type')?.includes('text/event-stream')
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
      count(null, JSON.stringify(result).length);
      note();
      return result;
    } catch (error) {
      // Also when it was stopped or broke off: KIT counts it all the same.
      if (taken) count(null, 0);
      note(errorText(error));
      throw error;
    }
  };
  let result;
  for (;;)
    try {
      result = await withoutEmptyReplies(
        ask,
        settings.maxTokens,
        signal,
        (reason) => steps?.add('retry', reason),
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
      if (piece.usage) usage = piece.usage;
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
