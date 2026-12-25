import { afterEach, expect, it, vi } from 'vitest';
import worker from '../apps/worker/src/index';
import type { Env } from '../apps/worker/src/env';
import { AGENT_PROMPT, agentRequestSchema } from '../packages/domain/src/agent';
import {
  AGENT_STREAM_TYPE,
  agentStreamEventSchema,
  EMPTY_REPLY,
  answerPreview,
} from '../packages/domain/src/agent-stream';

afterEach(() => vi.unstubAllGlobals());

it('shows only the answer text while a JSON reply is still arriving', () => {
  const reply =
    '```json\n{"answer": "Line one\\nSays \\"hi\\" \\u00e9t\\u00e9 [Source 1]", "proposals": [{"action":"create","kind":"fact","text":"\\"answer\\": \\"no\\""}]}\n```';
  let previous = '';
  for (let end = 0; end <= reply.length; end += 1) {
    const preview = answerPreview(reply.slice(0, end));
    // The visible text only ever grows, so it can be sent as appended parts.
    expect(preview.startsWith(previous)).toBe(true);
    previous = preview;
  }
  expect(previous).toBe('Line one\nSays "hi" été [Source 1]');
  expect(answerPreview('`')).toBe('');
  expect(answerPreview('{"proposals": [], "answer": "La')).toBe('La');
  expect(answerPreview('Plain reply without JSON')).toBe(
    'Plain reply without JSON',
  );
});

const env = (account: string): Env => ({
  ASSETS: { fetch: vi.fn() },
  APP_ORIGIN: 'https://app.example',
  SUPABASE_URL: 'https://auth.example',
  SUPABASE_ANON_KEY: 'public-fixture',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
  ASSISTANT_USER_ID: account,
  ASSISTANT_AGENT_BASE_URL: 'https://provider.example/v1',
  ASSISTANT_AGENT_API_KEY: 'fixture-key',
  ASSISTANT_AGENT_MODEL: 'fixture-model',
});

const request = (stream: boolean, steps = false) =>
  new Request('https://app.example/api/assistant/agent', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer fixture',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(
      agentRequestSchema.parse({
        kind: 'agent',
        system: AGENT_PROMPT,
        instructions: '',
        task: 'Explain.',
        context: {
          global: { documents: '', memory: [] },
          project: { documents: '', memory: [] },
        },
        store: false,
        max_tokens: 2_000,
        ...(stream && { stream: true }),
        ...(steps && { steps: true }),
      }),
    ),
  });

const sse = (parts: string[]) => {
  const encoder = new TextEncoder();
  const lines = [
    ...parts.map(
      (content) =>
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
    ),
    'data: [DONE]\n\n',
  ].join('');
  // Split mid-line to check that partial network chunks are reassembled.
  const chunks = lines.match(/[\s\S]{1,7}/g)!;
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  );
};

async function events(response: Response) {
  expect(response.headers.get('content-type')).toBe(AGENT_STREAM_TYPE);
  return (await response.text())
    .trim()
    .split('\n')
    .map((line) => agentStreamEventSchema.parse(JSON.parse(line)));
}

it('relays the answer while the model writes it and checks proposals at the end', async () => {
  const account = crypto.randomUUID();
  const forwarded: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = new Request(input, init);
      if (new URL(call.url).hostname === 'auth.example')
        return Response.json({ id: account });
      forwarded.push(await call.json());
      return sse([
        '{"answer": "Light ',
        'bends',
        ' [Source 1].", "proposals": [',
        '{"action":"create","kind":"fact","text":"Confirmed"},',
        '{"action":"create","kind":"fact","scope":"global","text":"x"}]}',
      ]);
    },
  );
  const response = await worker.fetch(request(true), env(account), {
    waitUntil: vi.fn(),
  });
  const received = await events(response);
  expect(forwarded[0]).toMatchObject({ stream: true, model: 'fixture-model' });
  expect(
    received
      .filter((event) => event.type === 'text')
      .map((event) => event.text)
      .join(''),
  ).toBe('Light bends [Source 1].');
  // Proposals are never streamed; the final event carries only valid ones.
  expect(received.at(-1)).toEqual({
    type: 'done',
    answer: 'Light bends [Source 1].',
    proposals: [{ action: 'create', kind: 'fact', text: 'Confirmed' }],
  });
});

it('reports a dropped stream as an error event and keeps whole replies working', async () => {
  const account = crypto.randomUUID();
  let mode: 'broken' | 'whole' = 'broken';
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = new Request(input, init);
      if (new URL(call.url).hostname === 'auth.example')
        return Response.json({ id: account });
      if (mode === 'whole')
        return Response.json({
          choices: [
            {
              message: {
                content: '{"answer":"Whole reply","proposals":[]}',
              },
            },
          ],
        });
      // The connection to the provider drops in the middle of the reply.
      let sent = false;
      const first = new TextEncoder().encode(
        `data: ${JSON.stringify({ choices: [{ delta: { content: '{"answer": "Half' } }] })}\n\n`,
      );
      return new Response(
        new ReadableStream({
          async pull(controller) {
            if (sent) {
              controller.error(new TypeError('network connection lost'));
              return;
            }
            sent = true;
            controller.enqueue(first);
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    },
  );
  const broken = await events(
    await worker.fetch(request(true), env(account), { waitUntil: vi.fn() }),
  );
  expect(broken.at(-1)).toEqual({
    type: 'error',
    error: 'The assistant reply was interrupted.',
  });
  // A provider that ignores `stream` still gets a normal JSON answer through.
  mode = 'whole';
  const whole = await worker.fetch(request(true), env(account), {
    waitUntil: vi.fn(),
  });
  expect(await whole.json()).toEqual({ answer: 'Whole reply', proposals: [] });
  const plain = await worker.fetch(request(false), env(account), {
    waitUntil: vi.fn(),
  });
  expect(await plain.json()).toEqual({ answer: 'Whole reply', proposals: [] });
});

it('uses the changed system prompt, reply length and model, but only allowed models', async () => {
  const account = crypto.randomUUID();
  const forwarded: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = new Request(input, init);
      if (new URL(call.url).hostname === 'auth.example')
        return Response.json({ id: account });
      forwarded.push(await call.json());
      return Response.json({
        choices: [{ message: { content: '{"answer":"Ok","proposals":[]}' } }],
      });
    },
  );
  const send = (changes: Record<string, unknown>) =>
    worker.fetch(
      new Request('https://app.example/api/assistant/agent', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer fixture',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          kind: 'agent',
          system: AGENT_PROMPT,
          instructions: '',
          task: 'Explain.',
          context: {
            global: { documents: '', memory: [] },
            project: { documents: '', memory: [] },
          },
          store: false,
          max_tokens: 2_000,
          ...changes,
        }),
      }),
      env(account),
      { waitUntil: vi.fn() },
    );
  const changed = await send({
    system: 'Answer in one sentence.',
    max_tokens: 500,
    model: 'fixture-model',
  });
  expect(changed.status).toBe(200);
  expect(forwarded.at(-1)).toMatchObject({
    model: 'fixture-model',
    max_tokens: 500,
    store: false,
    messages: [{ role: 'system', content: 'Answer in one sentence.' }, {}],
  });
  // Models outside the server's list, provider storage and out-of-range
  // lengths are refused before anything reaches the AI service.
  const calls = forwarded.length;
  expect((await send({ model: 'other-model' })).status).toBe(400);
  expect((await send({ store: true })).status).toBe(400);
  expect((await send({ max_tokens: 100_000 })).status).toBe(400);
  expect((await send({ system: ' ' })).status).toBe(400);
  expect(forwarded).toHaveLength(calls);
});

it('says why a reply was empty and shows only the answer of a cut one', async () => {
  const account = crypto.randomUUID();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  let lines: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new URL(new Request(input, init).url).hostname === 'auth.example')
        return Response.json({ id: account });
      return new Response(
        lines.map((line) => `data: ${JSON.stringify(line)}\n\n`).join(''),
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    },
  );
  const last = async (...sent: unknown[]) => {
    lines = sent;
    const response = await worker.fetch(request(true), env(account), {
      waitUntil: vi.fn(),
    });
    return (await events(response)).at(-1);
  };
  const thought = { choices: [{ delta: { reasoning_content: 'private' } }] };
  const end = (finish_reason: string) => ({
    choices: [{ delta: {}, finish_reason }],
  });
  const usage = { choices: [], usage: { completion_tokens: 6_000 } };
  expect(await last(thought, end('length'), usage)).toEqual({
    type: 'error',
    error: EMPTY_REPLY.NO_ROOM,
  });
  expect(await last(thought, end('stop'))).toMatchObject({
    error: EMPTY_REPLY.EMPTY,
  });
  expect(await last({ error: { message: 'private' } })).toMatchObject({
    error: EMPTY_REPLY.EMPTY,
  });
  expect(log.mock.calls.flat()).toEqual([
    'Assistant reply was empty: finish length',
    'Assistant reply was empty: finish stop',
    'Assistant reply was empty: finish unknown, provider error',
  ]);
  const text = (content: string) => ({ choices: [{ delta: { content } }] });
  expect(
    await last(text('{"answer": "Half an ans'), end('length')),
  ).toMatchObject({ type: 'done', answer: 'Half an ans', proposals: [] });
  expect(await last(text('{"ans'), end('length'))).toMatchObject({
    error: EMPTY_REPLY.NO_ROOM,
  });
  log.mockRestore();
});

it('relays the approach before the answer, only when asked for', async () => {
  const account = crypto.randomUUID();
  const sent: string[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = new Request(input, init);
      if (new URL(call.url).hostname === 'auth.example')
        return Response.json({ id: account });
      sent.push(await call.text());
      return sse(['{"approach": "I compare both.", ', '"answer": "B."}']);
    },
  );
  const run = async (steps: boolean) =>
    events(
      await worker.fetch(request(true, steps), env(account), {
        waitUntil: vi.fn(),
      }),
    );
  const shown = await run(true);
  expect(shown[0]!.type).toBe('thought');
  expect(shown.filter(({ type }) => type === 'thought').at(-1)).toEqual({
    type: 'thought',
    text: 'I compare both.',
  });
  expect(shown.at(-1)).toMatchObject({
    answer: 'B.',
    approach: 'I compare both.',
  });
  const plain = await run(false);
  expect(plain.some(({ type }) => type === 'thought')).toBe(false);
  expect(plain.at(-1)).not.toHaveProperty('approach');
  expect(sent[0]).toContain('Begin the JSON object with approach');
  expect(sent[1]).not.toContain('Begin the JSON object with approach');
});

it('tells the model why there are no search results', async () => {
  const account = crypto.randomUUID();
  const sent: string[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = new Request(input, init);
      if (new URL(call.url).hostname === 'auth.example')
        return Response.json({ id: account });
      sent.push(await call.text());
      return sse(['{"answer": "Ok"}']);
    },
  );
  const body = (await request(true).json()) as { context: object };
  for (const context of [
    body.context,
    { ...body.context, searchProblem: 'It found no pages.' },
  ]) {
    const response = await worker.fetch(
      new Request(request(true), {
        body: JSON.stringify({ ...body, context }),
      }),
      env(account),
      { waitUntil: vi.fn() },
    );
    await events(response);
  }
  expect(sent[0]).not.toContain('Never claim that you have no search tool');
  expect(sent[1]).toContain('Never claim that you have no search tool');
  expect(sent[1]).toContain('It found no pages.');
});

it('passes the stream of the model on unread when the browser decodes it', async () => {
  const account = crypto.randomUUID();
  const parts = ['{"answer": "Lo', 'ng"}'];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) =>
      new URL(new Request(input, init).url).hostname === 'auth.example'
        ? Response.json({ id: account })
        : sse(parts),
  );
  const body = (await request(true).json()) as object;
  const response = await worker.fetch(
    new Request(request(true), {
      body: JSON.stringify({ ...body, raw: true }),
    }),
    env(account),
    { waitUntil: vi.fn() },
  );
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  expect(await response.text()).toBe(await sse(parts).text());
});
