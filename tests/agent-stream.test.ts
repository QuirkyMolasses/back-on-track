import { afterEach, expect, it, vi } from 'vitest';
import { askHere } from './device-service';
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

const request = (stream: boolean, steps = false) =>
  agentRequestSchema.parse({
    kind: 'agent',
    system: AGENT_PROMPT,
    instructions: '',
    task: 'Explain.',
    context: { global: { documents: '' }, project: { documents: '' } },
    store: false,
    max_tokens: 2_000,
    ...(stream && { stream: true }),
    ...(steps && { steps: true }),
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

it('relays the answer while the model writes it and checks the rest at the end', async () => {
  const forwarded: unknown[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = new Request(input, init);
      forwarded.push(await call.json());
      return sse([
        '{"answer": "Light ',
        'bends',
        ' [Source 1].", "document": {"title": "T", "markdown": "# T"},',
        '"notes": [{"title":"No memory here","text":"x"}]}',
      ]);
    },
  );
  const response = await askHere(request(true));
  const received = await events(response);
  expect(forwarded[0]).toMatchObject({ stream: true, model: 'fixture-model' });
  expect(
    received
      .filter((event) => event.type === 'text')
      .map((event) => event.text)
      .join(''),
  ).toBe('Light bends [Source 1].');
  // Only the answer is streamed; the final event carries what is allowed.
  expect(received.at(-1)).toEqual({
    type: 'done',
    answer: 'Light bends [Source 1].',
    document: { title: 'T', markdown: '# T' },
  });
});

it('reports a dropped stream as an error event and keeps whole replies working', async () => {
  let mode: 'broken' | 'whole' = 'broken';
  vi.stubGlobal('fetch', async () => {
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
  });
  const broken = await events(await askHere(request(true)));
  expect(broken.at(-1)).toEqual({
    type: 'error',
    error: 'The assistant reply was interrupted.',
  });
  // A provider that ignores `stream` still gets a normal JSON answer through.
  mode = 'whole';
  const whole = await askHere(request(true));
  expect(await whole.json()).toEqual({ answer: 'Whole reply' });
  const plain = await askHere(request(false));
  expect(await plain.json()).toEqual({ answer: 'Whole reply' });
});

it('uses the changed system prompt, reply length and model, but only allowed models', async () => {
  const forwarded: Record<string, unknown>[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = new Request(input, init);
      forwarded.push(await call.json());
      return Response.json({
        choices: [{ message: { content: '{"answer":"Ok","proposals":[]}' } }],
      });
    },
  );
  const send = (changes: Record<string, unknown>) =>
    askHere({
      kind: 'agent',
      system: AGENT_PROMPT,
      instructions: '',
      task: 'Explain.',
      context: {
        global: { documents: '' },
        project: { documents: '' },
      },
      store: false,
      max_tokens: 2_000,
      ...changes,
    });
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
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  let lines: unknown[] = [];
  vi.stubGlobal('fetch', async () => {
    return new Response(
      lines.map((line) => `data: ${JSON.stringify(line)}\n\n`).join(''),
      { headers: { 'Content-Type': 'text/event-stream' } },
    );
  });
  const last = async (...sent: unknown[]) => {
    lines = sent;
    const response = await askHere(request(true));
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
  ).toMatchObject({ type: 'done', answer: 'Half an ans' });
  expect(await last(text('{"ans'), end('length'))).toMatchObject({
    error: EMPTY_REPLY.NO_ROOM,
  });
  log.mockRestore();
});

it('relays the approach before the answer, only when asked for', async () => {
  const sent: string[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = new Request(input, init);
      sent.push(await call.text());
      return sse(['{"approach": "I compare both.", ', '"answer": "B."}']);
    },
  );
  const run = async (steps: boolean) =>
    events(await askHere(request(true, steps)));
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
  const sent: string[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = new Request(input, init);
      sent.push(await call.text());
      return sse(['{"answer": "Ok"}']);
    },
  );
  const body = request(true) as { context: object };
  for (const context of [
    body.context,
    { ...body.context, searchProblem: 'It found no pages.' },
  ]) {
    const response = await askHere({ ...body, context });
    await events(response);
  }
  expect(sent[0]).not.toContain('Never claim that you have no search tool');
  expect(sent[1]).toContain('Never claim that you have no search tool');
  expect(sent[1]).toContain('It found no pages.');
});

it('passes the stream of the model on unread when the browser decodes it', async () => {
  const parts = ['{"answer": "Lo', 'ng"}'];
  vi.stubGlobal('fetch', async () => sse(parts));
  const body = request(true);
  const response = await askHere({ ...body, raw: true });
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  expect(await response.text()).toBe(await sse(parts).text());
});
