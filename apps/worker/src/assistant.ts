import { z } from 'zod';
import { AGENT_DOCUMENT_NOTE } from '../../../packages/domain/src/agent-document';
import { AGENT_PLANNING_NOTE } from '../../../packages/domain/src/agent-plans';
import { AGENT_FORM_NOTE } from '../../../packages/domain/src/applications';
import { AGENT_RESEARCH_NOTE } from '../../../packages/domain/src/web-search';
import { teamNote } from '../../../packages/domain/src/internal-team';
import {
  AGENT_WEB_NOTE,
  AGENT_LINKS_NOTE,
  agentResultSchema,
  projectProposals,
  type AgentRequest,
} from '../../../packages/domain/src/agent';
import {
  ASSISTANT_FIRST_RESPONSE_TIMEOUT,
  ASSISTANT_IDLE_TIMEOUT,
  ASSISTANT_TOTAL_TIMEOUT,
  assistantTranscriptSchema,
  type AssistantRequest,
  type AssistantSpeechRequest,
  type AssistantTranscriptionRequest,
} from '../../../packages/domain/src/assistant';
import { vaultDecode } from '../../../packages/domain/src/vault-crypto';
import {
  AGENT_STREAM_TYPE,
  answerPreview,
  type AgentStreamEvent,
} from '../../../packages/domain/src/agent-stream';
import { type CourseLearningRequest } from '../../../packages/domain/src/course-learning';
import { ApiError, type Env } from './env';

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
export type Upstream = { reply: Response; alive: () => void; done: () => void };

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
      error instanceof Error ? `${error.name}: ${error.message}` : error,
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
async function* replyPieces({ reply, alive }: Upstream) {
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
    yield pieces(lines).join('');
  }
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
    const completion = completionSchema.safeParse(
      await upstream.reply.json().catch(() => null),
    );
    const message = completion.success
      ? completion.data.choices[0]?.message
      : null;
    return message?.content || message?.refusal || '';
  } catch (error) {
    throw interrupted(error);
  } finally {
    upstream.done();
  }
}

/** An error while reading a started reply, as the user should see it. */
function interrupted(error: unknown) {
  if (error instanceof ApiError) return error;
  console.error(
    'Assistant reply failed:',
    error instanceof Error ? `${error.name}: ${error.message}` : error,
  );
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
  if (!transcript.success)
    throw new ApiError(
      422,
      'No speech could be transcribed from this recording.',
    );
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
  if (!text) throw new ApiError(502, 'The assistant returned an empty reply.');
  return Response.json({ text });
}

/** The single agent of before the teams; kept for tabs that still use it. */
export async function runAssistantAgent(
  provider: ReturnType<typeof assistantAgentProvider>,
  body: AgentRequest,
  signal: AbortSignal,
  allowedModels: string[] = [provider.model],
) {
  if (body.model !== undefined && !allowedModels.includes(body.model))
    throw new ApiError(400, 'This model is not available for the assistant.');
  return agentReply(
    await requestProvider(
      provider,
      'chat/completions',
      { model: body.model ?? provider.model, ...agentMessages(body) },
      signal,
      ASSISTANT_FIRST_RESPONSE_TIMEOUT,
    ),
    body,
  );
}

/** What an agent of the assistant is sent, without the model. */
export function agentMessages(body: AgentRequest) {
  const { team, ...reference } = body.context;
  return {
    store: body.store,
    max_tokens: body.max_tokens,
    ...(body.stream && { stream: true }),
    messages: [
      { role: 'system', content: body.system },
      {
        role: 'user',
        content: JSON.stringify({
          instructions: body.instructions,
          ...(body.context.web?.length && { web: AGENT_WEB_NOTE }),
          // One search per question: offered only before any results.
          ...(body.context.canSearch &&
            !body.context.web?.length && { research: AGENT_RESEARCH_NOTE }),
          ...(body.context.links?.length && { links: AGENT_LINKS_NOTE }),
          ...(body.context.form && { form: AGENT_FORM_NOTE }),
          output: AGENT_DOCUMENT_NOTE,
          planning: AGENT_PLANNING_NOTE,
          ...(team && { team: teamNote(team) }),
          task: body.task,
          reference,
        }),
      },
    ],
  };
}

export async function agentReply(upstream: Upstream, body: AgentRequest) {
  // A provider may ignore `stream`; its complete reply is handled as before.
  if (!streamed(upstream.reply))
    return Response.json(agentResult(await replyText(upstream), body));
  return streamAgentReply(upstream, body);
}

/** Checks the complete model reply and keeps only valid memory proposals. */
function agentResult(raw: string, body: AgentRequest) {
  const text = raw.trim();
  if (!text) throw new ApiError(502, 'The assistant returned an empty reply.');
  let value: unknown;
  try {
    value = JSON.parse(
      text.replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, ''),
    );
  } catch {
    return { answer: text.slice(0, 24_000), proposals: [] };
  }
  const result = agentResultSchema.safeParse(value);
  if (!result.success)
    throw new ApiError(502, 'The assistant returned an invalid answer.');
  return {
    answer: result.data.answer,
    proposals: projectProposals(
      result.data.proposals,
      body.context.project.memory,
    ),
    ...(result.data.document && { document: result.data.document }),
    ...(result.data.project && { project: result.data.project }),
    ...(result.data.questions?.length && {
      questions: result.data.questions,
    }),
    ...(body.context.canSearch &&
      !body.context.web?.length &&
      result.data.search && { search: result.data.search }),
    ...(body.context.links?.length && {
      ...(result.data.applications?.length && {
        applications: result.data.applications,
      }),
      ...(result.data.nothingNew && { nothingNew: true }),
    }),
    // Only a leader may split a task.
    ...(body.context.team?.role === 'leader' &&
      body.context.team.workers > 0 &&
      result.data.subtasks?.length && { subtasks: result.data.subtasks }),
    ...(body.context.form &&
      result.data.fields && { fields: result.data.fields }),
  };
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
      let previewed = 0;
      const relay = () => {
        const preview = answerPreview(raw).slice(0, 24_000);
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
        send({ type: 'done', ...agentResult(raw, body) });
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
