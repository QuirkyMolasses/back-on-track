import { afterEach, expect, it, vi } from 'vitest';
import { askHere } from './device-service';
import { AGENT_PROMPT, agentRequestSchema } from '../packages/domain/src/agent';
import {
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

const request = (stream: boolean) =>
  agentRequestSchema.parse({
    kind: 'agent',
    system: AGENT_PROMPT,
    instructions: '',
    task: 'Explain.',
    context: { global: { documents: '' }, project: { documents: '' } },
    store: false,
    max_tokens: 2_000,
    ...(stream && { stream: true }),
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

it('tells the model why there are no search results', async () => {
  const sent: string[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const call = new Request(input, init);
      sent.push(await call.text());
      return Response.json({
        choices: [{ message: { content: '{"answer":"Ok"}' } }],
      });
    },
  );
  const body = request(true) as { context: object };
  for (const context of [
    body.context,
    { ...body.context, searchProblem: 'It found no pages.' },
  ]) {
    await askHere({ ...body, context });
  }
  expect(sent[0]).not.toContain('Never claim that you have no search tool');
  expect(sent[1]).toContain('Never claim that you have no search tool');
  expect(sent[1]).toContain('It found no pages.');
});

it('passes the stream of the model on for the browser to decode', async () => {
  const sent = 'data: {"choices":[{"delta":{"content":"{"}}]}\n\n';
  const asked: unknown[] = [];
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    asked.push(JSON.parse(init.body as string));
    return new Response(sent, {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  const response = await askHere(request(true));
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  expect(await response.text()).toBe(sent);
  expect(asked).toMatchObject([
    { stream: true, stream_options: { include_usage: true } },
  ]);
});

it('says why a whole reply was empty', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  let finish = 'length';
  vi.stubGlobal('fetch', async () =>
    Response.json({
      choices: [
        {
          message: { content: '', thoughts: 'private' },
          finish_reason: finish,
        },
      ],
    }),
  );
  const error = async () =>
    ((await (await askHere(request(true))).json()) as { error: string }).error;
  expect(await error()).toBe(EMPTY_REPLY.NO_ROOM);
  finish = 'stop';
  expect(await error()).toBe(EMPTY_REPLY.EMPTY);
  expect(log.mock.calls.flat()).toEqual([
    'Assistant reply was empty: finish length',
    'Assistant reply was empty: finish stop',
  ]);
  log.mockRestore();
});
