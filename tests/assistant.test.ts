import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../apps/worker/src/index';
import { assistantRequest } from '../packages/domain/src/assistant';
import { courseLearningRequest } from '../packages/domain/src/course-learning';
import type { Env } from '../apps/worker/src/env';
import { askHere, fixtureProvider } from './device-service';

afterEach(() => vi.unstubAllGlobals());

const provider = fixtureProvider({
  url: 'https://assistant.example/api/v1',
  model: 'course-model-fixture',
  chatModel: 'chat-model-fixture',
  transcriptionModel: 'transcription-model-fixture',
  speechModel: 'speech-model-fixture',
  speechVoice: 'voice-fixture',
});

it('has no way for questions through the app’s own server', async () => {
  const account = '00000000-0000-4000-8000-000000000001';
  const env = {
    ASSETS: { fetch: vi.fn() },
    APP_ORIGIN: 'https://app.example',
    SUPABASE_URL: 'https://auth.example',
    SUPABASE_ANON_KEY: 'public-fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'service-fixture',
    ASSISTANT_USER_ID: account,
  } as unknown as Env;
  const hosts: string[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const { hostname, pathname } = new URL(new Request(input, init).url);
      hosts.push(hostname);
      return pathname === '/auth/v1/user'
        ? Response.json({ id: account })
        : Response.json([]);
    },
  );
  for (const path of ['', '/agent', '/course', '/transcription', '/speech']) {
    const response = await worker.fetch(
      new Request(`https://app.example/api/assistant${path}`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer owner',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(assistantRequest('My question')),
      }),
      env,
      { waitUntil: vi.fn() },
    );
    expect(response.ok).toBe(false);
  }
  expect(new Set(hosts)).toEqual(new Set(['auth.example']));
});

it('sends each kind of request in the form the service expects', async () => {
  const upstream = vi.fn(async (request: Request) => {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/v1/audio/transcriptions')
      return Response.json({ text: 'Spoken question', languages: [] });
    if (pathname === '/api/v1/audio/speech')
      return new Response('audio fixture', {
        headers: { 'Content-Type': 'audio/wav' },
      });
    return Response.json({
      choices: [{ message: { content: 'Written reply' } }],
    });
  });
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
    upstream(new Request(input, init)),
  );
  const last = () => upstream.mock.calls.at(-1)![0];
  const body = assistantRequest('My question', 'Keep the answer short.');
  expect((await askHere({ ...body, store: true }, provider)).status).toBe(400);
  expect(upstream).not.toHaveBeenCalled();

  expect(await (await askHere(body, provider)).json()).toEqual({
    text: 'Written reply',
  });
  expect(last().url).toBe('https://assistant.example/api/v1/chat/completions');
  expect(last().redirect).toBe('error');
  expect(last().headers.get('authorization')).toBe('Bearer fixture-key');
  expect(await last().json()).toEqual({
    model: 'chat-model-fixture',
    messages: body.messages,
    max_tokens: body.max_tokens,
    store: false,
    stream: true,
  });
  expect(body.messages[0].content).toBe(
    'Keep the answer short.\n\nMy question',
  );

  const recording = {
    kind: 'transcription',
    file: {
      name: 'recording.wav',
      type: 'audio/wav',
      data: btoa('a'.repeat(48)),
    },
  };
  expect(await (await askHere(recording, provider)).json()).toEqual({
    text: 'Spoken question',
  });
  const form = await last().formData();
  expect(Array.from(form.keys())).toEqual(['model', 'response_format', 'file']);
  expect(form.get('model')).toBe('transcription-model-fixture');
  const file = form.get('file') as File;
  expect(file.name).toBe('recording.wav');
  expect(await file.text()).toBe('a'.repeat(48));

  const spoken = await askHere(
    { kind: 'speech', input: 'Written reply' },
    provider,
  );
  expect(spoken.headers.get('content-type')).toBe('audio/wav');
  expect(await spoken.text()).toBe('audio fixture');
  expect(await last().json()).toEqual({
    input: 'Written reply',
    model: 'speech-model-fixture',
    voice: 'voice-fixture',
  });

  const study = courseLearningRequest('Explain this', '', 'An excerpt', []);
  expect((await askHere({ ...study, model: 'mine' }, provider)).status).toBe(
    400,
  );
  expect((await askHere(study, provider)).status).toBe(200);
  expect(await last().json()).toMatchObject({ model: 'course-model-fixture' });

  upstream.mockResolvedValueOnce(
    Response.json({ error: 'private details' }, { status: 401 }),
  );
  const denied = await askHere(body, provider);
  expect(denied.status).toBe(503);
  expect(await denied.json()).toEqual({
    error: 'The assistant service denied access to this operation.',
  });
});

describe('long messages', () => {
  const ask = (service: (request: Request) => Promise<Response>) => {
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
      service(new Request(input, init)),
    );
    return askHere(assistantRequest('x'.repeat(3_000), ''));
  };
  afterEach(() => vi.useRealTimers());

  it('assembles a streamed answer into one reply', async () => {
    const events = [
      { choices: [{ delta: { content: 'Long ' } }] },
      { choices: [{ delta: { content: 'answer' } }] },
    ]
      .map((e) => `data: ${JSON.stringify(e)}\n\n`)
      .join('');
    const response = await ask(
      async () =>
        new Response(`${events}data: [DONE]\n\n`, {
          headers: { 'Content-Type': 'text/event-stream' },
        }),
    );
    expect(await response.json()).toEqual({ text: 'Long answer' });
  });

  it('waits minutes for a slow start and then names the timeout', async () => {
    vi.useFakeTimers();
    const pending = ask(
      (request) =>
        new Promise((_, reject) =>
          request.signal.addEventListener('abort', () =>
            reject(request.signal.reason),
          ),
        ),
    );
    // Still waiting after the old two-minute limit.
    await vi.advanceTimersByTimeAsync(130_000);
    let settled = false;
    void pending.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(180_000);
    const response = await pending;
    expect(response.status).toBe(504);
    expect((await response.json()).error).toMatch(/did not start answering/);
  });

  it('says when a message is too long for the model', async () => {
    const response = await ask(async () =>
      Response.json(
        { error: { message: 'This model maximum context length is exceeded' } },
        { status: 400 },
      ),
    );
    expect(response.status).toBe(413);
    expect((await response.json()).error).toMatch(/too long/);
  });

  it('names a gateway that gave up waiting, with its status', async () => {
    const response = await ask(
      async () => new Response('<html>timeout</html>', { status: 524 }),
    );
    expect(response.status).toBe(504);
    expect((await response.json()).error).toMatch(
      /gave up before the model started answering \(HTTP 524\)/,
    );
  });

  it('retries once when the service is temporarily unavailable', async () => {
    vi.useFakeTimers();
    let calls = 0;
    const pending = ask(async () =>
      ++calls === 1
        ? new Response('busy', { status: 503 })
        : Response.json({ choices: [{ message: { content: 'Answer' } }] }),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    const response = await pending;
    expect(calls).toBe(2);
    expect(await response.json()).toEqual({ text: 'Answer' });
  });

  it('shows the status and error code of other refusals, not their text', async () => {
    const response = await ask(async () =>
      Response.json(
        {
          error: {
            message: 'secret user text',
            type: 'invalid_request_error',
            code: 'unsupported_value',
          },
        },
        { status: 400 },
      ),
    );
    expect(response.status).toBe(502);
    const { error } = await response.json();
    expect(error).toBe(
      'The assistant service could not process the request (HTTP 400, invalid_request_error, unsupported_value).',
    );
  });
});
