import { z } from 'zod';
import {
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
type Upstream = { reply: Response; alive: () => void; done: () => void };

async function requestProvider(
  provider: Pick<Provider, 'key' | 'url'>,
  path: 'chat/completions' | 'audio/transcriptions' | 'audio/speech',
  body: Record<string, unknown> | FormData,
  signal: AbortSignal,
  firstResponse = 60_000,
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
    // refusals. It is not logged: it could quote the user's message.
    const problem = (await upstream.text().catch(() => '')).slice(0, 500);
    console.error(
      `Assistant provider ${new URL(provider.url).host}/${path} returned ${upstream.status}`,
    );
    if (upstream.status === 401 || upstream.status === 403)
      throw new ApiError(
        503,
        'The assistant service denied access to this operation.',
      );
    if (upstream.status === 429)
      throw new ApiError(429, 'The assistant service reached its usage limit.');
    if (
      upstream.status === 413 ||
      (upstream.status === 400 &&
        /context|too long|maximum|tokens/i.test(problem))
    )
      throw new ApiError(
        413,
        'The message is too long for the assistant model. Shorten it or include less context.',
      );
    throw new ApiError(
      502,
      'The assistant service could not process the request.',
    );
  }
  const alive = () => waiting.reset(ASSISTANT_IDLE_TIMEOUT);
  alive();
  return { reply: upstream, alive, done: waiting.clear };
}

/** True for a reply the model streams as server-sent events. */
const streamed = (reply: Response) =>
  !!reply.headers.get('content-type')?.includes('text/event-stream');

/** The text pieces of a streamed reply, as the model writes them. */
async function* replyPieces({ reply, alive }: Upstream) {
  const reader = reply.body!.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  const pieces = (lines: string[]) =>
    lines.flatMap((line) => {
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

export async function runAssistantAgent(
  provider: ReturnType<typeof assistantAgentProvider>,
  body: AgentRequest,
  signal: AbortSignal,
  allowedModels: string[] = [provider.model],
) {
  if (body.model !== undefined && !allowedModels.includes(body.model))
    throw new ApiError(400, 'This model is not available for the assistant.');
  const upstream = await requestProvider(
    provider,
    'chat/completions',
    {
      model: body.model ?? provider.model,
      store: body.store,
      max_tokens: body.max_tokens,
      ...(body.stream && { stream: true }),
      messages: [
        { role: 'system', content: body.system },
        {
          role: 'user',
          content: JSON.stringify({
            instructions: body.instructions,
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
      try {
        for await (const piece of replyPieces(upstream)) {
          raw += piece;
          if (raw.length > 200_000)
            throw new ApiError(502, 'The assistant reply was too long.');
          const preview = answerPreview(raw).slice(0, 24_000);
          if (preview === shown) continue;
          send(
            preview.startsWith(shown)
              ? { type: 'text', text: preview.slice(shown.length) }
              : { type: 'reset', text: preview },
          );
          shown = preview;
        }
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
