import { UNTIL_STOPPED_NOTE } from '../../../packages/domain/src/until-stopped';
import { MEMORY_NOTE } from '../../../packages/domain/src/memory';
import { AGENT_MAIL_NOTE } from '../../../packages/domain/src/mail';
import { AGENT_BRIEF_NOTE } from '../../../packages/domain/src/agent-brief';
import {
  AGENT_STEPS,
  AGENT_STEPS_NOTE,
} from '../../../packages/domain/src/agent-steps';
import { z } from 'zod';
import { AGENT_DOCUMENT_NOTE } from '../../../packages/domain/src/agent-document';
import { AGENT_PLANNING_NOTE } from '../../../packages/domain/src/agent-plans';
import { LONG_DOCUMENT_NOTE } from '../../../packages/domain/src/long-document';
import {
  mayUsePaid,
  PAID_MODELS_NOTE,
} from '../../../packages/domain/src/paid-models';
import { AGENT_LIBRARY_NOTE } from '../../../packages/domain/src/agent-library';
import { AGENT_WORK_NOTE } from '../../../packages/domain/src/goal-work';
import {
  AGENT_APPLY_NOTE,
  AGENT_FORM_NOTE,
} from '../../../packages/domain/src/applications';
import { AGENT_RESEARCH_NOTE } from '../../../packages/domain/src/web-search';
import {
  ANSWER_LIMIT,
  AGENT_WEB_NOTE,
  AGENT_ADDED_NOTE,
  AGENT_HISTORY_NOTE,
  AGENT_LINKS_NOTE,
  AGENT_NO_RESULTS_NOTE,
  MEMORY_PLACES_NOTE,
  type AgentRequest,
} from '../../../packages/domain/src/agent';
import {
  ASSISTANT_FIRST_RESPONSE_TIMEOUT,
  ASSISTANT_IDLE_TIMEOUT,
  ASSISTANT_TOTAL_TIMEOUT,
  assistantTranscriptSchema,
  NO_SPEECH,
  type AssistantRequest,
  type AssistantSpeechRequest,
  type AssistantTranscriptionRequest,
} from '../../../packages/domain/src/assistant';
import { readAgentReply } from '../../../packages/domain/src/agent-reply';
import { vaultDecode } from '../../../packages/domain/src/vault-crypto';
import {
  AGENT_STREAM_TYPE,
  EMPTY_REPLY,
  answerPreview,
  type AgentStreamEvent,
} from '../../../packages/domain/src/agent-stream';
import { type CourseLearningRequest } from '../../../packages/domain/src/course-learning';
import { ApiError, loggable, type Env } from './env';

function assistantConnection(
  baseUrl: string | undefined,
  apiKey: string | undefined,
  modelName: string | undefined,
) {
  const base = URL.parse(baseUrl?.trim() ?? '');
  const key = apiKey?.trim();
  const model = modelName?.trim();
  if (
    !base ||
    base.protocol !== 'https:' ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    !model ||
    !key
  )
    throw new ApiError(
      503,
      'The assistant service needs valid server-side configuration.',
    );
  return {
    key,
    url: base.origin + base.pathname.replace(/\/+$/, ''),
    model,
  };
}

export function assistantProvider(env: Env) {
  if (!env.ASSISTANT_API_KEY?.trim())
    throw new ApiError(503, 'Add ASSISTANT_API_KEY to enable the assistant.');
  const connection = assistantConnection(
    env.ASSISTANT_API_BASE_URL,
    env.ASSISTANT_API_KEY,
    env.ASSISTANT_CHAT_MODEL,
  );
  return {
    ...connection,
    courseModel: env.ASSISTANT_COURSE_MODEL?.trim() || connection.model,
    transcriptionModel: env.ASSISTANT_TRANSCRIPTION_MODEL?.trim(),
    speechModel: env.ASSISTANT_SPEECH_MODEL?.trim(),
    speechVoice: env.ASSISTANT_SPEECH_VOICE?.trim(),
  };
}
type Provider = ReturnType<typeof assistantProvider>;

/** Models the agent may use; the first is the default. */
export function agentModelChoices(env: Env) {
  const agent = assistantAgentProvider(env).model;
  const separate =
    env.ASSISTANT_AGENT_BASE_URL !== undefined ||
    env.ASSISTANT_AGENT_API_KEY !== undefined ||
    env.ASSISTANT_AGENT_MODEL !== undefined;
  if (separate) return [agent];
  const provider = assistantProvider(env);
  return [...new Set([agent, provider.courseModel, provider.model])];
}

export function assistantAgentProvider(env: Env) {
  if (
    env.ASSISTANT_AGENT_BASE_URL !== undefined ||
    env.ASSISTANT_AGENT_API_KEY !== undefined ||
    env.ASSISTANT_AGENT_MODEL !== undefined
  )
    return assistantConnection(
      env.ASSISTANT_AGENT_BASE_URL,
      env.ASSISTANT_AGENT_API_KEY,
      env.ASSISTANT_AGENT_MODEL,
    );
  const { url, key, courseModel } = assistantProvider(env);
  return { url, key, model: courseModel };
}

const completionSchema = z.object({
  choices: z.array(
    z.object({
      message: z.object({
        content: z.string().nullish(),
        refusal: z.string().nullish(),
      }),
    }),
  ),
});

/** An abort that fires after `ms` unless it is pushed back. */
function timeLimit(ms: number) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reset = (next: number) => {
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(new DOMException('Timed out', 'TimeoutError')),
      next,
    );
  };
  reset(ms);
  return { signal: controller.signal, reset, clear: () => clearTimeout(timer) };
}

/** A provider reply and its timer: alive() after each piece, done() at the end. */
type Upstream = {
  reply: Response;
  alive: () => void;
  done: () => void;
  /** The last lines of a streamed reply, or a whole one: why it ended. */
  ending?: string;
};

/** The error for a reply without text; only fixed names are logged. */
function emptyReply({ ending = '' }: Upstream) {
  const finish = /"finish_reason":\s*"([\w-]{1,40})"/.exec(ending)?.[1];
  const failed = /"error":\s*[{"]/.test(ending);
  console.error(
    `Assistant reply was empty: finish ${finish ?? 'unknown'}${failed ? ', provider error' : ''}`,
  );
  return new ApiError(
    502,
    finish === 'length' ? EMPTY_REPLY.NO_ROOM : EMPTY_REPLY.EMPTY,
  );
}

/**
 * The provider's own error identifiers (`type`, `code`), when it sends them
 * in the usual `{ error: { type, code } }` form. They are short fixed names
 * such as "context_length_exceeded", never message text, so they are safe to
 * log and to show; anything else is dropped.
 */
function providerErrorCodes(problem: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(problem);
  } catch {
    return '';
  }
  const error = (parsed as { error?: unknown } | null)?.error;
  if (!error || typeof error !== 'object') return '';
  return (['type', 'code'] as const)
    .map((field) => (error as Record<string, unknown>)[field])
    .filter(
      (value): value is string | number =>
        (typeof value === 'string' && /^[\w.-]{1,60}$/.test(value)) ||
        typeof value === 'number',
    )
    .join(', ');
}

/** Statuses that mean "try again": the service is overloaded or restarting. */
const TEMPORARY = new Set([500, 502, 503, 529]);
/** Statuses a gateway in front of the model sends when it gave up waiting. */
const GATEWAY_TIMEOUT = new Set([408, 504, 522, 524]);

/** Turns a refused provider request into the error the user should see. */
function providerRefusal(status: number, problem: string) {
  const codes = providerErrorCodes(problem);
  const reference = `HTTP ${status}${codes ? `, ${codes}` : ''}`;
  // Said before the length check: "budget has been exceeded" is not a length.
  if (/budget/i.test(problem) && status >= 400 && status < 500)
    return new ApiError(
      402,
      'The credit for external models is used up or not set up.',
    );
  if (status === 401 || status === 403)
    return new ApiError(
      503,
      'The assistant service denied access to this operation.',
    );
  if (status === 429)
    return /quota|billing|insufficient|credit/i.test(problem)
      ? new ApiError(429, 'The assistant service reached its usage limit.')
      : new ApiError(
          429,
          'The assistant service is receiving too many requests. Wait a moment and try again.',
        );
  if (
    status === 413 ||
    ((status === 400 || status === 422) &&
      /context|too long|too large|maximum|max_tokens|tokens|length|exceed/i.test(
        problem,
      ))
  )
    return new ApiError(
      413,
      'The message is too long for the assistant model. Shorten it or include less context.',
    );
  if (GATEWAY_TIMEOUT.has(status))
    return new ApiError(
      504,
      `The assistant service gave up before the model started answering (${reference}). Long messages take longer to read; please try again.`,
    );
  if (TEMPORARY.has(status))
    return new ApiError(
      503,
      `The assistant service is temporarily unavailable (${reference}). Please try again in a moment.`,
    );
  return new ApiError(
    502,
    `The assistant service could not process the request (${reference}).`,
  );
}

export async function requestProvider(
  provider: Pick<Provider, 'key' | 'url'>,
  path: 'chat/completions' | 'audio/transcriptions' | 'audio/speech',
  body: Record<string, unknown> | FormData,
  signal: AbortSignal,
  firstResponse = 60_000,
  attempt = 1,
): Promise<Upstream> {
  const isForm = body instanceof FormData;
  const waiting = timeLimit(firstResponse);
  const upstream = await fetch(`${provider.url}/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${provider.key}`,
      ...(!isForm && { 'Content-Type': 'application/json' }),
    },
    body: isForm ? body : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.any([
      signal,
      waiting.signal,
      AbortSignal.timeout(ASSISTANT_TOTAL_TIMEOUT),
    ]),
  }).catch((error: unknown) => {
    waiting.clear();
    // Log the transport failure (never the key) so operators can diagnose it.
    console.error(
      `Assistant provider ${new URL(provider.url).host}/${path} unreachable:`,
      loggable(error),
    );
    if (waiting.signal.aborted)
      throw new ApiError(
        504,
        `The assistant did not start answering within ${Math.round(firstResponse / 60_000) || 1} minute(s). The service may be busy; please try again.`,
      );
    throw new ApiError(502, 'The assistant provider could not be reached.');
  });
  if (!upstream.ok) {
    waiting.clear();
    // The provider's error text tells a too-long message from other
    // refusals. Only its status and error codes are logged: the text could
    // quote the user's message.
    const problem = (await upstream.text().catch(() => '')).slice(0, 2_000);
    const codes = providerErrorCodes(problem);
    console.error(
      `Assistant provider ${new URL(provider.url).host}/${path} returned ${upstream.status}${codes ? ` (${codes})` : ''}, attempt ${attempt}`,
    );
    // Models differ in the levels they know: without one, it thinks as usual.
    if (
      upstream.status === 400 &&
      !isForm &&
      'reasoning_effort' in body &&
      /reasoning.?effort/i.test(problem) &&
      !signal.aborted
    ) {
      const rest = { ...body };
      delete rest.reasoning_effort;
      return requestProvider(
        ...([provider, path, rest, signal, firstResponse, attempt] as const),
      );
    }
    // An overloaded or restarting service often succeeds a moment later;
    // one quiet retry saves the user from resending a long message.
    if (TEMPORARY.has(upstream.status) && attempt === 1 && !signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      signal.throwIfAborted();
      return requestProvider(
        provider,
        path,
        body,
        signal,
        firstResponse,
        attempt + 1,
      );
    }
    throw providerRefusal(upstream.status, problem);
  }
  const alive = () => waiting.reset(ASSISTANT_IDLE_TIMEOUT);
  alive();
  return { reply: upstream, alive, done: waiting.clear };
}

/** True for a reply the model streams as server-sent events. */
const streamed = (reply: Response) =>
  !!reply.headers.get('content-type')?.includes('text/event-stream');

/**
 * Most pieces of a reasoning model are its hidden thoughts. They are skipped
 * unread, since decoding them would use up the Worker's computing time.
 */
const VISIBLE = /"(?:content|refusal)":\s*"/;

/** The text pieces of a streamed reply, as the model writes them. */
async function* replyPieces(upstream: Upstream) {
  const { reply, alive } = upstream;
  let ending: string[] = [];
  const reader = reply.body!.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  const pieces = (lines: string[]) =>
    lines.flatMap((line) => {
      if (!VISIBLE.test(line)) return [];
      const data = line.match(/^data:\s?(.*)$/)?.[1]?.trim();
      if (!data || data === '[DONE]') return [];
      let chunk: unknown;
      try {
        chunk = JSON.parse(data);
      } catch {
        return [];
      }
      const parsed = streamChunkSchema.safeParse(chunk);
      const delta = parsed.success ? parsed.data.choices[0]?.delta : null;
      return [delta?.content ?? delta?.refusal ?? ''];
    });
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    alive();
    pending += value;
    const lines = pending.split('\n');
    pending = lines.pop() ?? '';
    ending = [...ending, ...lines.filter(Boolean).slice(-6)].slice(-6);
    yield pieces(lines).join('');
  }
  upstream.ending = [...ending, pending].join('\n');
  yield pieces([pending]).join('');
}

/** The complete reply text, whether the provider streamed it or not. */
async function replyText(upstream: Upstream) {
  try {
    if (streamed(upstream.reply)) {
      let text = '';
      for await (const piece of replyPieces(upstream)) {
        text += piece;
        if (text.length > 200_000)
          throw new ApiError(502, 'The assistant reply was too long.');
      }
      return text;
    }
    const whole: unknown = await upstream.reply.json().catch(() => null);
    const completion = completionSchema.safeParse(whole);
    const message = completion.success
      ? completion.data.choices[0]?.message
      : null;
    const text = message?.content || message?.refusal || '';
    if (!text.trim()) upstream.ending = JSON.stringify(whole) ?? '';
    return text;
  } catch (error) {
    throw interrupted(error);
  } finally {
    upstream.done();
  }
}

/** An error while reading a started reply, as the user should see it. */
function interrupted(error: unknown) {
  if (error instanceof ApiError) return error;
  console.error('Assistant reply failed:', loggable(error));
  return new ApiError(
    502,
    error instanceof Error && error.name === 'TimeoutError'
      ? 'The assistant stopped answering. Please try again.'
      : 'The assistant reply was interrupted.',
  );
}

export async function transcribeAssistant(
  provider: Provider,
  body: AssistantTranscriptionRequest,
  signal: AbortSignal,
) {
  const { file } = body;
  const form = new FormData();
  if (provider.transcriptionModel) {
    form.set('model', provider.transcriptionModel);
    form.set('response_format', 'json');
  }
  form.set(
    'file',
    new Blob([vaultDecode(file.data)], { type: file.type }),
    file.name,
  );
  const upstream = await requestProvider(
    provider,
    'audio/transcriptions',
    form,
    signal,
  );
  const transcript = assistantTranscriptSchema.safeParse(
    await upstream.reply.json().catch(() => null),
  );
  upstream.done();
  if (!transcript.success) throw new ApiError(422, NO_SPEECH);
  return Response.json(transcript.data);
}

export async function answerAssistant(
  provider: Provider,
  body: AssistantRequest | CourseLearningRequest,
  signal: AbortSignal,
) {
  // Streamed from the provider so a long answer is not cut by a fixed
  // deadline; the app still receives it complete.
  const upstream = await requestProvider(
    provider,
    'chat/completions',
    {
      model: body.kind === 'course' ? provider.courseModel : provider.model,
      messages: body.messages,
      store: body.store,
      max_tokens: body.max_tokens,
      stream: true,
    },
    signal,
    ASSISTANT_FIRST_RESPONSE_TIMEOUT,
  );
  const text = (await replyText(upstream)).trim();
  if (!text) throw emptyReply(upstream);
  return Response.json({ text });
}

export async function runAssistantAgent(
  provider: ReturnType<typeof assistantAgentProvider>,
  body: AgentRequest,
  signal: AbortSignal,
  allowedModels: string[] = [provider.model],
  /** Whether this is a paid model of another company that may be used. */
  isPaid: (model: string) => Promise<boolean> = async () => false,
) {
  const other = body.model !== undefined && !allowedModels.includes(body.model);
  // Never for a chat that can hold anything private.
  if (
    other &&
    !(
      mayUsePaid(body.context.memoryPlaces?.current ?? 'personal') &&
      (await isPaid(body.model!))
    )
  )
    throw new ApiError(400, 'This model is not available for the assistant.');
  const upstream = await requestProvider(
    provider,
    'chat/completions',
    {
      model: body.model ?? provider.model,
      store: body.store,
      max_tokens: body.max_tokens,
      ...(body.effort && { reasoning_effort: body.effort }),
      ...(body.stream && { stream: true }),
      ...(body.raw && { stream_options: { include_usage: true } }),
      messages: [
        { role: 'system', content: body.system },
        {
          role: 'user',
          content: JSON.stringify({
            instructions: body.instructions,
            ...(body.context.web?.length && { web: AGENT_WEB_NOTE }),
            // A working session has its own instructions for the same tools.
            ...(body.context.work && { work: AGENT_WORK_NOTE }),
            ...(body.context.canSearch &&
              !body.context.work && { research: AGENT_RESEARCH_NOTE }),
            ...(body.context.history?.length && {
              history: AGENT_HISTORY_NOTE,
            }),
            ...(body.context.searchProblem && {
              noResults: AGENT_NO_RESULTS_NOTE,
            }),
            ...(body.context.added?.length && { added: AGENT_ADDED_NOTE }),
            ...(body.context.links?.length && { links: AGENT_LINKS_NOTE }),
            ...(body.context.form && { form: AGENT_FORM_NOTE }),
            ...(body.context.canApply && { applying: AGENT_APPLY_NOTE }),
            ...(body.context.library && { library: AGENT_LIBRARY_NOTE }),
            ...(body.context.memory && { memory: MEMORY_NOTE }),
            ...(body.context.untilStopped && {
              untilStopped: UNTIL_STOPPED_NOTE,
            }),
            ...(body.context.mail && { mail: AGENT_MAIL_NOTE }),
            ...(body.context.contents && { brief: AGENT_BRIEF_NOTE }),
            ...(body.context.memory &&
              body.context.memoryPlaces && { places: MEMORY_PLACES_NOTE }),
            ...(body.steps && { steps: AGENT_STEPS_NOTE }),
            output: AGENT_DOCUMENT_NOTE,
            ...(body.context.contents && { longDocuments: LONG_DOCUMENT_NOTE }),
            ...(body.context.models && { models: PAID_MODELS_NOTE }),
            planning: AGENT_PLANNING_NOTE,
            task: body.task,
            reference: body.context,
          }),
        },
      ],
    },
    signal,
    ASSISTANT_FIRST_RESPONSE_TIMEOUT,
  );
  // A provider may ignore `stream`; its complete reply is handled as before.
  if (!streamed(upstream.reply))
    return Response.json(
      agentResult(await replyText(upstream), body, upstream),
    );
  if (body.raw) {
    // Passed on unread: decoding a long answer here took more computing time
    // than a request may use, and the reply broke off.
    upstream.done();
    return new Response(upstream.reply.body, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-store',
      },
    });
  }
  // Tabs opened before the browser could decode it.
  return streamAgentReply(upstream, body);
}

/** Checks the complete model reply and keeps only what the request allows. */
function agentResult(raw: string, body: AgentRequest, upstream: Upstream) {
  const text = raw.trim();
  if (!text) throw emptyReply(upstream);
  let result;
  try {
    result = readAgentReply(text, body);
  } catch (error) {
    throw new ApiError(502, (error as Error).message);
  }
  if (!result) throw emptyReply(upstream);
  return result;
}

const streamChunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullish(),
            refusal: z.string().nullish(),
          })
          .nullish(),
      }),
    )
    .catch([]),
});

/**
 * Relays the answer as the model writes it. Only the answer text is sent
 * while streaming; proposals arrive with the final, fully checked result.
 */
function streamAgentReply(upstream: Upstream, body: AgentRequest) {
  const encoder = new TextEncoder();
  const events = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: AgentStreamEvent) =>
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      let raw = '';
      let shown = '';
      let thought = '';
      let previewed = 0;
      const relay = () => {
        // It comes before the answer, so it is complete once that begins.
        const approach =
          body.steps && !shown
            ? answerPreview(raw, 'approach').slice(0, AGENT_STEPS.chars)
            : '';
        if (approach && approach !== thought) {
          thought = approach;
          send({ type: 'thought', text: thought });
        }
        const preview = answerPreview(raw).slice(0, ANSWER_LIMIT);
        if (preview === shown) return;
        send(
          preview.startsWith(shown)
            ? { type: 'text', text: preview.slice(shown.length) }
            : { type: 'reset', text: preview },
        );
        shown = preview;
      };
      try {
        for await (const piece of replyPieces(upstream)) {
          raw += piece;
          if (raw.length > 200_000)
            throw new ApiError(502, 'The assistant reply was too long.');
          // The preview re-reads the whole reply, so it is taken at most
          // every 150 ms (and once more at the end).
          if (Date.now() - previewed < 150) continue;
          previewed = Date.now();
          relay();
        }
        relay();
        send({ type: 'done', ...agentResult(raw, body, upstream) });
      } catch (error) {
        send({ type: 'error', error: interrupted(error).message });
      } finally {
        upstream.done();
        controller.close();
      }
    },
  });
  return new Response(events, {
    headers: {
      'Content-Type': AGENT_STREAM_TYPE,
      'Cache-Control': 'no-store',
    },
  });
}

export async function speakAssistant(
  provider: Provider,
  body: AssistantSpeechRequest,
  signal: AbortSignal,
) {
  const { reply, done } = await requestProvider(
    provider,
    'audio/speech',
    {
      input: body.input,
      ...(provider.speechModel && { model: provider.speechModel }),
      ...(provider.speechVoice && { voice: provider.speechVoice }),
    },
    signal,
  );
  // The audio is passed through as it arrives; the browser limits its wait.
  done();
  const type = reply.headers.get('content-type');
  if (!type?.startsWith('audio/') || !reply.body) {
    await reply.body?.cancel();
    throw new ApiError(
      502,
      'The assistant service did not return playable audio.',
    );
  }
  return new Response(reply.body, { headers: { 'Content-Type': type } });
}
