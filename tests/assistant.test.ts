import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../apps/worker/src/index';
import { assistantRequest } from '../packages/domain/src/assistant';
import { courseLearningRequest } from '../packages/domain/src/course-learning';
import type { Env } from '../apps/worker/src/env';

afterEach(() => vi.unstubAllGlobals());

it('forwards only a permitted account’s validated payload and keeps the key server-side', async () => {
  const account = '00000000-0000-4000-8000-000000000001';
  const env: Env = {
    ASSETS: { fetch: vi.fn() },
    APP_ORIGIN: 'https://app.example',
    SUPABASE_URL: 'https://auth.example',
    SUPABASE_ANON_KEY: 'public-fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'service-fixture',
    ASSISTANT_API_KEY: 'assistant-secret-fixture',
    ASSISTANT_API_BASE_URL: 'https://assistant.example/api/v1',
    ASSISTANT_CHAT_MODEL: 'private-model-fixture',
    ASSISTANT_COURSE_MODEL: 'course-model-fixture',
    ASSISTANT_TRANSCRIPTION_MODEL: 'transcription-model-fixture',
    ASSISTANT_SPEECH_MODEL: 'speech-model-fixture',
    ASSISTANT_SPEECH_VOICE: 'voice-fixture',
    ASSISTANT_USER_ID: account,
  };
  const upstream = vi.fn(async (request: Request) => {
    if (new URL(request.url).pathname === '/api/v1/audio/transcriptions')
      return Response.json({ text: 'Spoken question', languages: [] });
    if (new URL(request.url).pathname === '/api/v1/audio/speech')
      return new Response('audio fixture', {
        headers: {
          'Content-Type': 'audio/wav',
          'X-Provider': 'private-fixture',
        },
      });
    return Response.json({
      choices: [{ message: { content: 'Written reply' } }],
    });
  });
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (new URL(request.url).pathname === '/auth/v1/user') {
        const owner = request.headers.get('authorization') === 'Bearer owner';
        return Response.json({ id: owner ? account : 'another-account' });
      }
      return upstream(request);
    },
  );
  const context = { waitUntil: vi.fn() };
  const body = assistantRequest('My question', 'Keep the answer short.');
  const transcription = {
    kind: 'transcription',
    file: {
      name: 'recording.wav',
      type: 'audio/wav',
      data: btoa('a'.repeat(48)),
    },
  };
  const send = (token: string, value: unknown, runtime = env, suffix = '') =>
    worker.fetch(
      new Request(`${env.APP_ORIGIN}/api/assistant${suffix}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(value),
      }),
      runtime,
      context,
    );
  expect((await send('another-user', body)).status).toBe(403);
  expect(
    (await send('another-user', transcription, env, '/transcription')).status,
  ).toBe(403);
  expect((await send('owner', { ...body, store: true })).status).toBe(400);
  expect((await send('owner', transcription)).status).toBe(400);
  const missingKey = await send('owner', body, {
    ...env,
    ASSISTANT_API_KEY: undefined,
  });
  expect(missingKey.status).toBe(503);
  expect(await missingKey.json()).toEqual({
    error: 'Add ASSISTANT_API_KEY to enable the assistant.',
  });
  expect(
    (
      await send('owner', body, {
        ...env,
        ASSISTANT_API_BASE_URL: 'http://assistant.example/api/v1',
      })
    ).status,
  ).toBe(503);
  expect(upstream).not.toHaveBeenCalled();

  const response = await send('owner', body);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ text: 'Written reply' });
  const forwarded = upstream.mock.calls[0]![0];
  expect(forwarded.url).toBe(
    'https://assistant.example/api/v1/chat/completions',
  );
  expect(forwarded.redirect).toBe('error');
  expect(forwarded.headers.get('authorization')).toBe(
    'Bearer assistant-secret-fixture',
  );
  expect(await forwarded.json()).toEqual({
    model: 'private-model-fixture',
    messages: body.messages,
    max_tokens: body.max_tokens,
    store: false,
    stream: true,
  });
  expect(body.messages[0].content).toBe(
    'Keep the answer short.\n\nMy question',
  );
  const transcribed = await send('owner', transcription, env, '/transcription');
  expect(transcribed.headers.get('cache-control')).toBe('no-store');
  expect(await transcribed.json()).toEqual({ text: 'Spoken question' });
  const forwardedAudio = upstream.mock.calls[1]![0];
  expect(forwardedAudio.url).toBe(
    'https://assistant.example/api/v1/audio/transcriptions',
  );
  const form = await forwardedAudio.formData();
  expect(Array.from(form.keys())).toEqual(['model', 'response_format', 'file']);
  expect(form.get('model')).toBe('transcription-model-fixture');
  expect(form.get('response_format')).toBe('json');
  const file = form.get('file') as File;
  expect(file.name).toBe('recording.wav');
  expect(file.type).toBe('audio/wav');
  expect(await file.text()).toBe('a'.repeat(48));
  const speech = { kind: 'speech', input: 'Written reply' };
  expect((await send('another-user', speech, env, '/speech')).status).toBe(403);
  const spoken = await send('owner', speech, env, '/speech');
  expect(spoken.headers.get('cache-control')).toBe('no-store');
  expect(spoken.headers.get('content-type')).toBe('audio/wav');
  expect(spoken.headers.get('x-provider')).toBeNull();
  expect(await spoken.text()).toBe('audio fixture');
  const forwardedSpeech = upstream.mock.calls[2]![0];
  expect(forwardedSpeech.url).toBe(
    'https://assistant.example/api/v1/audio/speech',
  );
  expect(await forwardedSpeech.json()).toEqual({
    input: speech.input,
    model: 'speech-model-fixture',
    voice: 'voice-fixture',
  });

  upstream.mockResolvedValueOnce(
    Response.json({ error: 'private details' }, { status: 401 }),
  );
  const denied = await send('owner', body);
  expect(denied.status).toBe(503);
  expect(await denied.json()).toEqual({
    error: 'The assistant service denied access to this operation.',
  });

  const study = courseLearningRequest(
    'Explain this',
    '',
    '[Source 1]\nA study excerpt',
    [],
  );
  expect((await send('another-user', study, env, '/course')).status).toBe(403);
  expect(
    (
      await send(
        'owner',
        { ...study, model: 'client-selected' },
        env,
        '/course',
      )
    ).status,
  ).toBe(400);
  const studied = await send('owner', study, env, '/course');
  expect(studied.status).toBe(200);
  expect(await studied.json()).toEqual({ text: 'Written reply' });
  expect(await upstream.mock.calls.at(-1)![0].json()).toEqual({
    model: 'course-model-fixture',
    messages: study.messages,
    max_tokens: study.max_tokens,
    store: false,
    stream: true,
  });
});

it('tells the browser only the model names, never the service address or speech models', async () => {
  const account = '00000000-0000-4000-8000-000000000001';
  const env: Env = {
    ASSETS: { fetch: vi.fn() },
    APP_ORIGIN: 'https://app.example',
    SUPABASE_URL: 'https://auth.example',
    SUPABASE_ANON_KEY: 'public-fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'service-fixture',
    ASSISTANT_API_KEY: 'assistant-secret-fixture',
    ASSISTANT_API_BASE_URL: 'https://hidden-provider.example/api/v1',
    ASSISTANT_CHAT_MODEL: 'private-model-fixture',
    ASSISTANT_COURSE_MODEL: 'course-model-fixture',
    ASSISTANT_TRANSCRIPTION_MODEL: 'transcription-model-fixture',
    ASSISTANT_SPEECH_MODEL: 'speech-model-fixture',
    ASSISTANT_SPEECH_VOICE: 'voice-fixture',
    ASSISTANT_USER_ID: account,
  };
  vi.stubGlobal('fetch', async () => Response.json({ id: account }));
  const response = await worker.fetch(
    new Request(`${env.APP_ORIGIN}/api/assistant`, {
      headers: { Authorization: 'Bearer owner' },
    }),
    env,
    { waitUntil: vi.fn() },
  );
  const text = await response.text();
  expect(JSON.parse(text)).toEqual({
    available: true,
    model: 'course-model-fixture',
    models: {
      agent: 'course-model-fixture',
      agentChoices: ['course-model-fixture', 'private-model-fixture'],
      chat: 'private-model-fixture',
      course: 'course-model-fixture',
    },
  });
  for (const hidden of [
    'hidden-provider',
    'transcription-model',
    'speech-model',
    'voice-fixture',
    'assistant-secret',
  ])
    expect(text).not.toContain(hidden);
});

describe('long messages', () => {
  const account = '00000000-0000-4000-8000-000000000001';
  const env: Env = {
    ASSETS: { fetch: vi.fn() },
    APP_ORIGIN: 'https://app.example',
    SUPABASE_URL: 'https://auth.example',
    SUPABASE_ANON_KEY: 'public-fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'service-fixture',
    ASSISTANT_API_KEY: 'assistant-secret-fixture',
    ASSISTANT_API_BASE_URL: 'https://assistant.example/api/v1',
    ASSISTANT_CHAT_MODEL: 'private-model-fixture',
    ASSISTANT_USER_ID: account,
  };
  const ask = (provider: (request: Request) => Promise<Response>) => {
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        if (new URL(request.url).pathname === '/auth/v1/user')
          return Response.json({ id: account });
        return provider(request);
      },
    );
    return worker.fetch(
      new Request(`${env.APP_ORIGIN}/api/assistant`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer owner',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(assistantRequest('x'.repeat(3_000), '')),
      }),
      env,
      { waitUntil: vi.fn() },
    );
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
