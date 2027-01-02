import { expect, it, vi } from 'vitest';
import { stepLog } from '../packages/domain/src/agent-steps';
import {
  readUsage,
  sumUp,
  type RequestMeasure,
} from '../packages/domain/src/measure';
import { askHere, fixtureProvider } from './device-service';

const reply = vi.hoisted(() => ({ body: (): Response => new Response() }));
vi.mock('../apps/web/src/assistant-store', async (original) => ({
  ...(await original<object>()),
  readPrepromptForSend: async () => 'Be brief.',
  readAgentSettings: async () => ({
    ...{ systemPrompt: 'System', maxTokens: 900, stream: true },
  }),
  recordAssistantRequest: async (
    _account: string,
    _key: CryptoKey,
    request: object,
  ) => request,
}));
vi.mock('../apps/web/src/ai-services', async (original) => ({
  ...(await original<object>()),
  serve: (_account: string, request: unknown) =>
    askHere(request, fixtureProvider({ fetch: async () => reply.body() }), [
      'own:big',
    ]),
}));
import { runAgent } from '../apps/web/src/assistant-api';

const answer = '{"answer":"Yes."}';
const usage = {
  ...{ prompt_tokens: 1_000, completion_tokens: 50 },
  prompt_tokens_details: { cached_tokens: 800 },
  completion_tokens_details: { reasoning_tokens: 30 },
};
const whole = (more: object) => () =>
  Response.json({ choices: [{ message: { content: answer } }], ...more });
const streamed = (more: object[]) => () =>
  new Response(
    [{ choices: [{ delta: { content: answer } }] }, ...more]
      .map((piece) => `data: ${JSON.stringify(piece)}\n\n`)
      .concat('data: [DONE]\n\n')
      .join(''),
    { headers: { 'content-type': 'text/event-stream' } },
  );
const models = {
  instructions: undefined,
  next: () => ({ model: 'own:big', by: 'own', effort: 'low' }),
  now: () => 'own:big',
  sees: () => false,
  charge: () => 0,
} as never;
const ask = async () => {
  const requests: RequestMeasure[] = [];
  const steps = stepLog();
  const done = runAgent(
    crypto.randomUUID(),
    {} as CryptoKey,
    'What is due?',
    { global: { documents: 'g' }, project: { documents: 'p' } },
    new AbortController().signal,
    { models, steps, onText: () => {}, measure: (one) => requests.push(one) },
  );
  await done.catch(() => {});
  return requests;
};

it('reads what a service reports, whether it streams or not', async () => {
  for (const body of [
    whole({ usage }),
    streamed([
      { choices: [{ delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage },
    ]),
  ]) {
    reply.body = body;
    const [request, ...more] = await ask();
    expect(more).toEqual([]);
    expect(request).toMatchObject({
      model: 'own:big',
      usage: {
        ...{ input: 1_000, cached: 800, output: 50, thinking: 30, cost: null },
      },
    });
    expect(request!.estimated).toBeUndefined();
  }
});

it('marks as estimated what no service reported, and never fills in the rest', async () => {
  reply.body = whole({});
  const [request] = await ask();
  expect(request).toMatchObject({ estimated: true });
  expect(request!.usage).toMatchObject({ cached: null, thinking: null });
  expect(request!.usage.input).toBeGreaterThan(300);
  expect(request!.usage.output).toBeGreaterThan(0);
  expect(readUsage({ total_tokens: 3 })).toBeNull();
  expect(readUsage('broken')).toBeNull();
  expect(readUsage({ prompt_tokens: 3 })).toEqual({
    ...{ input: 3, cached: null, output: 0, thinking: null, cost: null },
  });
});

it('counts nothing for a request that was refused', async () => {
  reply.body = () =>
    Response.json({ error: { message: 'No' } }, { status: 401 });
  const [request] = await ask();
  // Refused: nothing was read or written.
  expect(request!.usage).toMatchObject({ input: 0, output: 0 });
});

it('sums up an answer, and names a cost only when all of it is known', () => {
  const one: RequestMeasure = {
    model: 'azure.gpt',
    usage: {
      input: 1_000,
      cached: null,
      output: 50,
      thinking: null,
      cost: 0.5,
    },
  };
  expect(sumUp([one, one])).toEqual({
    ...{ requests: 2, input: 2_000, cached: null, output: 100 },
    ...{ estimated: false, cost: 1 },
  });
  const free = { ...one, usage: { ...one.usage, cost: null } };
  expect(sumUp([one, { ...free, estimated: true }])).toMatchObject({
    ...{ estimated: true, cost: null },
  });
  expect(sumUp([]).cost).toBeNull();
});
