import { z } from 'zod';
import {
  agentResultSchema,
  projectProposals,
  type AgentRequest,
} from '../../../packages/domain/src/agent';
import {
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
import {
  COURSE_RESPONSE_TIMEOUT,
  type CourseLearningRequest,
} from '../../../packages/domain/src/course-learning';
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

async function requestProvider(
  provider: Pick<Provider, 'key' | 'url'>,
  path: 'chat/completions' | 'audio/transcriptions' | 'audio/speech',
  body: Record<string, unknown> | FormData,
  signal: AbortSignal,
  timeout = 60_000,
) {
  const isForm = body instanceof FormData;
  const upstream = await fetch(`${provider.url}/${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${provider.key}`,
      ...(!isForm && { 'Content-Type': 'application/json' }),
    },
    body: isForm ? body : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
  }).catch((error: unknown) => {
    // Log the transport failure (never the key) so operators can diagnose it.
    console.error(
      `Assistant provider ${new URL(provider.url).host}/${path} unreachable:`,
      error instanceof Error ? `${error.name}: ${error.message}` : error,
    );
    throw new ApiError(502, 'The assistant provider could not be reached.');
  });
  if (!upstream.ok) {
    await upstream.body?.cancel();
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
    throw new ApiError(
      502,
      'The assistant service could not process the request.',
    );
  }
  return upstream;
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
  const reply = await requestProvider(
    provider,
    'audio/transcriptions',
    form,
    signal,
  );
  const transcript = assistantTranscriptSchema.safeParse(
    await reply.json().catch(() => null),
  );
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
  const reply = await requestProvider(
    provider,
    'chat/completions',
    {
      model: body.kind === 'course' ? provider.courseModel : provider.model,
      messages: body.messages,
      store: body.store,
      max_tokens: body.max_tokens,
    },
    signal,
    body.kind === 'course' ? COURSE_RESPONSE_TIMEOUT : undefined,
  );
  const completion = completionSchema.safeParse(
    await reply.json().catch(() => null),
  );
  const message = completion.success
    ? completion.data.choices[0]?.message
    : null;
  const text = message?.content?.trim() || message?.refusal?.trim();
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
  const reply = await requestProvider(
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
    COURSE_RESPONSE_TIMEOUT,
  );
  // A provider may ignore `stream`; its complete reply is handled as before.
  if (!reply.headers.get('content-type')?.includes('text/event-stream')) {
    const completion = completionSchema.safeParse(
      await reply.json().catch(() => null),
    );
    const message = completion.success
      ? completion.data.choices[0]?.message
      : null;
    return Response.json(
      agentResult(message?.content || message?.refusal || '', body),
    );
  }
  return streamAgentReply(reply, body);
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
function streamAgentReply(reply: Response, body: AgentRequest) {
  const encoder = new TextEncoder();
  const events = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: AgentStreamEvent) =>
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      let raw = '';
      let shown = '';
      let pending = '';
      const take = (line: string) => {
        const data = line.match(/^data:\s?(.*)$/)?.[1]?.trim();
        if (!data || data === '[DONE]') return;
        let chunk: unknown;
        try {
          chunk = JSON.parse(data);
        } catch {
          return;
        }
        const parsed = streamChunkSchema.safeParse(chunk);
        const delta = parsed.success ? parsed.data.choices[0]?.delta : null;
        raw += delta?.content ?? delta?.refusal ?? '';
      };
      try {
        const reader = reply
          .body!.pipeThrough(new TextDecoderStream())
          .getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          pending += value;
          const lines = pending.split('\n');
          pending = lines.pop() ?? '';
          lines.forEach(take);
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
        take(pending);
        send({ type: 'done', ...agentResult(raw, body) });
      } catch (error) {
        if (!(error instanceof ApiError))
          console.error(
            'Assistant stream failed:',
            error instanceof Error ? `${error.name}: ${error.message}` : error,
          );
        send({
          type: 'error',
          error:
            error instanceof ApiError
              ? error.message
              : 'The assistant reply was interrupted.',
        });
      } finally {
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
  const reply = await requestProvider(
    provider,
    'audio/speech',
    {
      input: body.input,
      ...(provider.speechModel && { model: provider.speechModel }),
      ...(provider.speechVoice && { voice: provider.speechVoice }),
    },
    signal,
  );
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
