import { beforeEach, expect, it, vi } from 'vitest';
import { stepLog } from '../packages/domain/src/agent-steps';
import {
  costOf,
  measuredSchema,
  partSizes,
  readUsage,
  summed,
  type ModelPrice,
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
import { forgetMeasured, keepMeasured, meter } from '../apps/web/src/measure';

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
  const taken = meter();
  const steps = stepLog();
  taken.watch('', '', steps);
  const done = runAgent(
    crypto.randomUUID(),
    {} as CryptoKey,
    'What is due?',
    { global: { documents: 'g' }, project: { documents: 'p' } },
    new AbortController().signal,
    { models, steps, onText: () => {}, measure: taken.of('') },
  );
  await done.catch(() => {});
  return measuredSchema.parse(taken.done()).requests;
};
beforeEach(() => forgetMeasured());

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
      ...{ who: '', model: 'own:big', effort: 'low', tries: 1 },
      usage: {
        ...{ input: 1_000, cached: 800, output: 50, thinking: 30, cost: null },
      },
    });
    expect(request!.estimated).toBeUndefined();
    expect(request!.failed).toBeUndefined();
    expect(request!.parts).toMatchObject({ system: 6, preprompt: 9, task: 12 });
    expect(request!.parts.rules).toBeGreaterThan(1_000);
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

it('notes a request that failed', async () => {
  reply.body = () =>
    Response.json({ error: { message: 'No' } }, { status: 401 });
  const [request] = await ask();
  expect(request!.failed).toBeTruthy();
  // Refused: nothing was read or written.
  expect(request!.usage).toMatchObject({ input: 0, output: 0 });
});

const request = (change: Partial<RequestMeasure> = {}): RequestMeasure => ({
  ...{ who: '', model: 'own:big', ms: 10, held: 0, tries: 1, parts: {} },
  usage: {
    ...{ input: 1_000_000, cached: null, output: 100_000 },
    ...{ thinking: null, cost: null },
  },
  ...change,
});
const price = (change: Partial<ModelPrice> = {}): ModelPrice => ({
  ...{ id: 'own:big', currency: '€', input: 2, output: 10 },
  updatedAt: '2027-01-01T00:00:00.000Z',
  ...change,
});

it('counts cost only from what KIT says or the user entered', () => {
  const plain = request();
  expect(costOf([plain], [price()]).amounts['€']).toBeCloseTo(3);
  const cached = request({ usage: { ...plain.usage, cached: 500_000 } });
  expect(costOf([cached], [price()]).amounts['€']).toBeCloseTo(3);
  expect(costOf([cached], [price({ cached: 0.2 })]).amounts['€']).toBeCloseTo(
    2.1,
  );
  expect(costOf([plain], [])).toEqual({
    ...{ amounts: {}, estimated: false, unknown: ['own:big'] },
  });
  // Two currencies are never added up; KIT's own word comes first.
  const kit = request({
    model: 'azure.gpt',
    usage: { ...plain.usage, cost: 0.5 },
  });
  const both = costOf(
    [kit, { ...plain, estimated: true }],
    [price(), price({ id: 'azure.gpt' })],
  );
  expect(both.amounts['$']).toBe(0.5);
  expect(both.amounts['€']).toBeCloseTo(3);
  expect(both).toMatchObject({ estimated: true, unknown: [] });
});

it('sums up the agent and its subagents', () => {
  const steps = stepLog();
  // One line may stand for several searches, and old lines make room.
  steps.add('search', 'a; b; c', 3);
  for (let index = 0; index < 60; index++) steps.add('read', `${index}`);
  steps.add('retry');
  const taken = meter();
  taken.watch('', '', steps);
  const helper = stepLog();
  helper.add('search', 'd');
  taken.watch('subagent:1', 'Prices', helper);
  const said = { ...request().usage, cached: 10, thinking: 5 };
  taken.of('')(request({ parts: { task: 10, web: 30 } }));
  taken.of('subagent:1')(
    request({ usage: said, tries: 3, failed: 'x', parts: { task: 30 } }),
  );
  const measured = taken.done();
  expect(summed(measured)).toMatchObject({
    ...{ searches: 4, read: 60, retries: 3, failures: 1 },
    tokens: {
      ...{ requests: 2, cached: 10, cacheUnsaid: 1, thinking: 5 },
    },
  });
  expect(summed(measured, 'subagent:1')).toMatchObject({
    ...{ searches: 1, read: 0, retries: 2 },
  });
  expect(partSizes(measured.requests)).toEqual([
    { name: 'web', mean: 30, requests: 1 },
    { name: 'task', mean: 20, requests: 2 },
  ]);
  expect(measured.work[1]!.title).toBe('Prices');
  // An answer without a request is nothing to show.
  keepMeasured('someone', {
    ...{ id: '1', question: 'q', place: 'p', at: '' },
    measured: { ms: 1, requests: [], work: [] },
  });
});
