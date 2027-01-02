import { UNTIL_STOPPED_NOTE } from './until-stopped';
import { LEAN_MEMORY_NOTES, MEMORY_NOTE } from './memory';
import { AGENT_MAIL_NOTE } from './mail';
import { AGENT_REMINDERS_NOTE } from './reminders';
import { AGENT_BRIEF_NOTE } from './agent-brief';
import { AGENT_STEPS_NOTE } from './agent-steps';
import { z } from 'zod';
import { AGENT_DOCUMENT_NOTE } from './agent-document';
import { AGENT_PLANNING_NOTE } from './agent-plans';
import { LONG_DOCUMENT_NOTE } from './long-document';
import { PHOTOS_NOTE } from './photos';
import { CREW_NOTE, subagentsNote } from './subagents';
import { mayUsePaid, MODELS_NOTE } from './chat-models';
import { AGENT_LIBRARY_NOTE } from './agent-library';
import { AGENT_WORK_NOTE } from './goal-work';
import {
  AGENT_APPLY_NOTE,
  AGENT_FORM_NOTE,
  AGENT_PATH_NOTE,
} from './applications';
import { AGENT_DESIGN_NOTE } from './canva';
import { AGENT_RESEARCH_NOTE } from './web-search';
import {
  AGENT_WEB_NOTE,
  AGENT_ADDED_NOTE,
  AGENT_HISTORY_NOTE,
  AGENT_FAILURE_NOTE,
  AGENT_LINKS_NOTE,
  AGENT_NO_RESULTS_NOTE,
  MEMORY_PLACES_NOTE,
  type AgentContext,
  type AgentRequest,
} from './agent';
import {
  ASSISTANT_FIRST_RESPONSE_TIMEOUT,
  ASSISTANT_IDLE_TIMEOUT,
  ASSISTANT_TOTAL_TIMEOUT,
  assistantTranscriptSchema,
  NO_SPEECH,
  type AssistantOutbound,
  type AssistantSpeechRequest,
  type AssistantTranscriptionRequest,
} from './assistant';
import { readAgentReply } from './agent-reply';
import { readUsage, type Usage } from './measure';
import { LISTED_NOTE, SHARED_NOTE } from './context-plan';
import { inOrder } from './request-order';
import { vaultDecode } from './vault-crypto';
import { EMPTY_REPLY } from './agent-stream';
import { ApiError, loggable } from './api-error';

/** A service and the way this device reaches it. */
export type Provider = {
  url: string;
  key: string;
  /** Answers unless the request names another model. */
  model: string;
  transcriptionModel?: string;
  speechModel?: string;
  speechVoice?: string;
  /** Secret: lets Privatemode reuse what it read for this account before. */
  cacheSalt?: string;
  /** The extension, the phone or Privatemode's encryption; never a server. */
  fetch: (url: string, init: RequestInit) => Promise<Response>;
};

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
  /** A whole reply: why it ended, and what it took. */
  ending?: string;
  usage?: Usage | null;
  /** How often it was sent. */
  tries: number;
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

/**
 * The request without what this service or model does not know, as its refusal
 * names it; null if it says nothing of the kind.
 */
export function adapted(body: Record<string, unknown>, problem: string) {
  const { max_tokens: room, ...rest } = body;
  if (room !== undefined && /max_completion_tokens/.test(problem))
    return { ...rest, max_completion_tokens: room };
  const field = room === undefined ? 'max_completion_tokens' : 'max_tokens';
  // It writes less at once. A too long question is another matter.
  if (problem.includes(field) && !/context/i.test(problem)) {
    const most = (problem.match(/\d{4,}/g) ?? [])
      .map(Number)
      .filter((number) => number < Number(body[field]));
    if (most.length) return { ...body, [field]: Math.max(...most) };
  }
  // A level it does not know never makes it think longer than wanted: then as
  // short as it can, else as usual.
  if ('reasoning_effort' in body && /reasoning.?effort/i.test(problem)) {
    const { reasoning_effort: effort, ...without } = body;
    return effort === 'medium'
      ? { ...without, reasoning_effort: 'low' }
      : without;
  }
  for (const name of ['stream_options', 'store', 'cache_salt'])
    if (name in body && new RegExp(`\\b${name}\\b`).test(problem))
      return Object.fromEntries(
        Object.entries(body).filter(([key]) => key !== name),
      );
  return null;
}

/** What services refused, by address, model and level, as long as this runs. */
const refused = new Map<string, string[]>();
const refusals = (provider: Provider, body: Record<string, unknown>) =>
  [provider.url, body.model, body.reasoning_effort].join(' ');
/** A request as this model took it the last time. */
const fitted = (provider: Provider, body: Record<string, unknown>) =>
  (refused.get(refusals(provider, body)) ?? []).reduce(
    (known, problem) => adapted(known, problem) ?? known,
    body,
  );

export async function requestProvider(
  provider: Provider,
  path: 'chat/completions' | 'audio/transcriptions' | 'audio/speech',
  body: Record<string, unknown> | FormData,
  signal: AbortSignal,
  firstResponse = 60_000,
  attempt = 1,
  /** The request before anything was left out of it. */
  whole = body,
): Promise<Upstream> {
  const sent =
    body === whole && !(body instanceof FormData)
      ? fitted(provider, body)
      : body;
  const isForm = sent instanceof FormData;
  const waiting = timeLimit(firstResponse);
  const upstream = await provider
    .fetch(`${provider.url}/${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${provider.key}`,
        ...(!isForm && { 'Content-Type': 'application/json' }),
      },
      body: isForm ? sent : JSON.stringify(sent),
      redirect: 'error',
      signal: AbortSignal.any([
        signal,
        waiting.signal,
        AbortSignal.timeout(ASSISTANT_TOTAL_TIMEOUT),
      ]),
    })
    .catch((error: unknown) => {
      waiting.clear();
      // The device already knows what it lacks, such as the extension.
      if (error instanceof ApiError) throw error;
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
    const other =
      !isForm && [400, 422].includes(upstream.status) && !signal.aborted
        ? adapted(sent, problem)
        : null;
    if (other) {
      const key = refusals(provider, whole as Record<string, unknown>);
      refused.set(key, [...(refused.get(key) ?? []), problem]);
      return requestProvider(
        ...([provider, path, other, signal, firstResponse] as const),
        ...([attempt, whole] as const),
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
        sent,
        signal,
        firstResponse,
        attempt + 1,
        whole,
      );
    }
    throw providerRefusal(upstream.status, problem);
  }
  const alive = () => waiting.reset(ASSISTANT_IDLE_TIMEOUT);
  alive();
  return { reply: upstream, alive, done: waiting.clear, tries: attempt };
}

/** True for a reply the model streams as server-sent events. */
const streamed = (reply: Response) =>
  !!reply.headers.get('content-type')?.includes('text/event-stream');

/** The text of a reply that came whole. */
async function replyText(upstream: Upstream) {
  try {
    const whole: unknown = await upstream.reply.json().catch(() => null);
    const completion = completionSchema.safeParse(whole);
    const message = completion.success
      ? completion.data.choices[0]?.message
      : null;
    const text = message?.content || message?.refusal || '';
    upstream.usage = readUsage((whole as { usage?: unknown } | null)?.usage);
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

/** A text, with photos in the form every service with such models takes. */
const withImages = (images: string[] | undefined, text: string) =>
  images?.length
    ? [
        { type: 'text', text },
        ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
      ]
    : text;

/** What the app itself tells the model, in this order, and when. */
const RULES: Record<
  string,
  {
    when?: (context: AgentContext, body: AgentRequest) => unknown;
    text: string | ((context: AgentContext) => string);
  }
> = {
  web: { when: ({ web }) => web?.length, text: AGENT_WEB_NOTE },
  // A working session has its own instructions for the same tools.
  work: { when: ({ work }) => work, text: AGENT_WORK_NOTE },
  research: {
    when: ({ canSearch, work }) => canSearch && !work,
    text: AGENT_RESEARCH_NOTE,
  },
  history: { when: ({ history }) => history?.length, text: AGENT_HISTORY_NOTE },
  noResults: {
    when: ({ searchProblem }) => searchProblem,
    text: AGENT_NO_RESULTS_NOTE,
  },
  added: { when: ({ added }) => added?.length, text: AGENT_ADDED_NOTE },
  links: { when: ({ links }) => links?.length, text: AGENT_LINKS_NOTE },
  form: { when: ({ form }) => form, text: AGENT_FORM_NOTE },
  path: { when: ({ path }) => path, text: AGENT_PATH_NOTE },
  design: { when: ({ design }) => design, text: AGENT_DESIGN_NOTE },
  applying: { when: ({ canApply }) => canApply, text: AGENT_APPLY_NOTE },
  library: { when: ({ library }) => library, text: AGENT_LIBRARY_NOTE },
  memory: {
    when: ({ memory }) => memory,
    text: ({ memory }) =>
      memory?.form ? LEAN_MEMORY_NOTES[memory.form] : MEMORY_NOTE,
  },
  untilStopped: {
    when: ({ untilStopped }) => untilStopped,
    text: UNTIL_STOPPED_NOTE,
  },
  mail: { when: ({ mail }) => mail, text: AGENT_MAIL_NOTE },
  reminders: {
    when: ({ reminders }) => reminders,
    text: AGENT_REMINDERS_NOTE,
  },
  brief: { when: ({ contents }) => contents, text: AGENT_BRIEF_NOTE },
  places: {
    when: ({ memory, memoryPlaces }) =>
      memory && memory.form !== 'read' && memoryPlaces,
    text: MEMORY_PLACES_NOTE,
  },
  steps: { when: (_, { steps }) => steps, text: AGENT_STEPS_NOTE },
  output: { text: AGENT_DOCUMENT_NOTE },
  longDocuments: { when: ({ contents }) => contents, text: LONG_DOCUMENT_NOTE },
  models: { when: ({ models }) => models, text: MODELS_NOTE },
  subagents: {
    when: ({ canDelegate }) => canDelegate,
    text: ({ canDelegate }) => subagentsNote(canDelegate === 'briefed'),
  },
  crew: { when: ({ crew }) => crew, text: CREW_NOTE },
  failure: { when: ({ lastFailure }) => lastFailure, text: AGENT_FAILURE_NOTE },
  planning: { text: AGENT_PLANNING_NOTE },
  listed: { when: ({ listed }) => listed?.length, text: LISTED_NOTE },
  shared: { when: ({ shared }) => shared, text: SHARED_NOTE },
  photos: { when: (_, { images }) => images?.length, text: PHOTOS_NOTE },
};
const ruleText = (name: string, context: AgentContext) => {
  const text = RULES[name]?.text ?? '';
  return typeof text === 'string' ? text : text(context);
};
/** The rules this request needs, by name. */
export const rulesFor = (body: AgentRequest) =>
  Object.fromEntries(
    Object.entries(RULES)
      .filter(([, { when }]) => !when || when(body.context, body))
      .map(([name]) => [name, ruleText(name, body.context)]),
  );
/** Everything the model is told, in the order it is sent. */
function agentInput(body: AgentRequest) {
  const { context, instructions, task, order } = body;
  const rules = rulesFor(body);
  if (order)
    return inOrder(order, {
      ...{ instructions, task, context, rules },
      text: (name) => ruleText(name, context),
    });
  const { photos, ...others } = rules;
  return {
    ...{ instructions, ...others, task },
    ...(photos && { photos }),
    reference: context,
  };
}
const jsonLength = (value: unknown) => JSON.stringify(value)?.length ?? 0;
/** Characters of each part: what the app says, and all that is given along. */
export function requestParts(body: AgentRequest): Record<string, number> {
  const { instructions, task, context, order } = body;
  const rules = rulesFor(body);
  // Some stay in an ordered request although their occasion has passed.
  for (const name of order?.rules ?? [])
    rules[name] ??= ruleText(name, context);
  const sizes = {
    system: body.system.length,
    rules: jsonLength(rules),
    preprompt: instructions.length,
    task: task.length,
    photos: body.images?.reduce((sum, image) => sum + image.length, 0) ?? 0,
    ...Object.fromEntries(
      Object.entries(context).map(([name, value]) => [name, jsonLength(value)]),
    ),
  };
  return Object.fromEntries(
    Object.entries(sizes).filter(([, length]) => length > 0),
  );
}

export async function runAssistantAgent(
  provider: Provider,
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
      ...(body.stream && {
        stream: true,
        stream_options: { include_usage: true },
      }),
      // Without an order there is nothing worth finding again.
      ...(body.order &&
        provider.cacheSalt && { cache_salt: provider.cacheSalt }),

      messages: [
        { role: 'system', content: body.system },
        {
          role: 'user',
          content: withImages(body.images, JSON.stringify(agentInput(body))),
        },
      ],
    },
    signal,
    ASSISTANT_FIRST_RESPONSE_TIMEOUT,
  );
  // A provider may ignore `stream`; its complete reply is handled as before.
  if (!streamed(upstream.reply)) {
    const text = await replyText(upstream);
    const { usage = null, tries } = upstream;
    try {
      return Response.json(agentResult(text, body, upstream), {
        headers: told({ usage, tries }),
      });
    } catch (error) {
      // An unusable reply is paid for all the same.
      if (error instanceof ApiError)
        return Response.json(
          { error: error.message },
          { status: error.status, headers: told({ usage, tries }) },
        );
      throw error;
    }
  }
  // The browser decodes it as it arrives: see readModelStream.
  upstream.done();
  return new Response(upstream.reply.body, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      ...told({ tries: upstream.tries }),
    },
  });
}

/** What is known of a request besides its reply, for the one who asked. */
const TOLD = 'X-Request-Measure';
type Told = { usage?: Usage | null; tries: number };
const told = (what: Told) => ({ [TOLD]: JSON.stringify(what) });
export const readTold = (response: Response): Told =>
  JSON.parse(response.headers.get(TOLD) ?? '{"tries":1}') as Told;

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

/** One request to a service; what goes wrong is a reply with its reason. */
export async function askService(
  provider: Provider,
  request: AssistantOutbound,
  signal: AbortSignal,
  models?: string[],
  isPaid?: (model: string) => Promise<boolean>,
): Promise<Response> {
  try {
    if (request.kind === 'agent')
      return await runAssistantAgent(provider, request, signal, models, isPaid);
    if (request.kind === 'transcription')
      return await transcribeAssistant(provider, request, signal);
    return await speakAssistant(provider, request, signal);
  } catch (error) {
    if (error instanceof ApiError)
      return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
}
