import { describe, expect, it, vi, afterEach } from 'vitest';
import worker from '../apps/worker/src/index';
import type { Env } from '../apps/worker/src/env';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import { privateContentApi } from '../apps/web/src/private-content-api';
import {
  applyToChat,
  DEFAULT_EXTERNAL_SETTINGS,
  EXTERNAL,
  externalMarkdown,
  externalPrompt,
  readExternalReply,
  type ExternalChat,
} from '../packages/domain/src/external-agent';

afterEach(() => vi.unstubAllGlobals());
const at = '2026-12-23T10:00:00.000Z';
const chat = (): ExternalChat => ({
  id: crypto.randomUUID(),
  title: 'Batteries',
  created_at: at,
  updated_at: at,
  turns: [
    {
      question: 'Write a thesis',
      answer: '',
      at,
      done: false,
      cost: 0,
      models: [],
      log: [],
    },
  ],
  notes: [],
  document: { title: '', sections: [] },
  sources: [],
});

describe('replies of the external agent', () => {
  it('separates the visible text from the actions', () => {
    const reply = readExternalReply(
      '<think>hidden <done/></think>I look for sources.\n<search>solid state battery review</search><read>https://example.org/a</read>\n<note>Fact (https://example.org/a)</note><document title="Batteries"/><section title="1 Intro" after="0 Abstract">Text with <read>kept</read></section><remember>Studies chemistry</remember><forget id="ab"/><delegate title="Costs" role="Critic">Find <search>prices</search></delegate><model id="alias.x"/><done/>',
    );
    expect(reply.text).toBe('I look for sources.');
    expect(reply.actions).toEqual([
      { type: 'search', text: 'solid state battery review' },
      { type: 'read', text: 'https://example.org/a' },
      { type: 'note', text: 'Fact (https://example.org/a)' },
      { type: 'document', title: 'Batteries' },
      {
        type: 'section',
        title: '1 Intro',
        text: 'Text with <read>kept</read>',
        after: '0 Abstract',
      },
      { type: 'remember', text: 'Studies chemistry' },
      { type: 'forget', id: 'ab' },
      {
        type: 'delegate',
        title: 'Costs',
        role: 'Critic',
        text: 'Find <search>prices</search>',
      },
      { type: 'model', id: 'alias.x' },
      { type: 'done' },
    ]);
  });
  it('hides unfinished tags and keeps a section that was cut off', () => {
    expect(readExternalReply('I write now. <sect').text).toBe('I write now.');
    expect(readExternalReply('Now <search>half a que').actions).toEqual([]);
    expect(readExternalReply('a < b and c > d').text).toBe('a < b and c > d');
    const cut = readExternalReply('<section title="1 Intro">The first half');
    expect(cut).toMatchObject({ text: '', writing: '1 Intro' });
    const first = applyToChat(chat(), cut.actions);
    const whole = applyToChat(
      first,
      readExternalReply('<append title="1 intro">of a sentence.</append>')
        .actions,
    );
    expect(externalMarkdown(whole.document)).toBe(
      '## 1 Intro\n\nThe first half of a sentence.',
    );
  });
  it('orders, replaces and removes sections', () => {
    const done = applyToChat(
      chat(),
      readExternalReply(
        '<section title="A">a</section><section title="C">c</section><section title="B" after="A">b</section><section title="A">new</section><remove title="C"/>',
      ).actions,
    );
    expect(done.document.sections).toEqual([
      { title: 'A', markdown: 'new' },
      { title: 'B', markdown: 'b' },
    ]);
  });
  it('keeps every step within the limit, with the task always included', () => {
    const big = chat();
    big.notes = Array.from({ length: 200 }, () => 'n'.repeat(2_000));
    big.document.sections = Array.from({ length: 80 }, (_, index) => ({
      title: `Section ${index}`,
      markdown: 'word '.repeat(10_000),
    }));
    const prompt = externalPrompt({
      chat: big,
      steps: EXTERNAL.steps,
      status: null,
      models: [],
      model: null,
      spent: 0,
      left: 1,
      web: true,
      step: 1,
      today: '2026-12-23',
      results: ['r'.repeat(90_000), 's'.repeat(90_000)],
    });
    expect(prompt.length).toBeLessThanOrEqual(EXTERNAL.prompt);
    expect(prompt).toContain('Write a thesis');
    expect(prompt).toContain('No external model can be used now');
  });
});

it('stores its chats, memory and settings apart from everything else', async () => {
  const database = new PrivateContentDatabase('account', {
    version: 1,
    tables: {},
  });
  const call = (method: string, body?: unknown) =>
    privateContentApi(database, '/api/external', method, body);
  const first = chat();
  const memory = [{ id: 'a', text: 'Studies chemistry', savedAt: at }];
  await call('PUT', { chat: first });
  await call('PUT', { remember: memory });
  // Another device adds and removes single entries.
  await call('PUT', { remember: [{ id: 'b', text: 'Old', savedAt: at }] });
  await call('PUT', { forget: ['b'] });
  await call('PUT', { settings: DEFAULT_EXTERNAL_SETTINGS });
  expect(await call('GET')).toEqual({
    chats: [first],
    memory,
    settings: DEFAULT_EXTERNAL_SETTINGS,
  });
  expect(
    await privateContentApi(database, '/api/assistant/chats', 'GET'),
  ).toMatchObject({ chats: [] });
  await call('PUT', { deleteChat: first.id });
  expect(await call('GET')).toMatchObject({ chats: [], memory });
});

describe('the external route', () => {
  const account = '00000000-0000-4000-8000-000000000001';
  const env = (host: string) =>
    ({
      ASSETS: { fetch: vi.fn() },
      APP_ORIGIN: 'https://app.example',
      SUPABASE_URL: 'https://auth.example',
      SUPABASE_ANON_KEY: 'public-fixture',
      SUPABASE_SERVICE_ROLE_KEY: 'service-fixture',
      ASSISTANT_API_KEY: 'assistant-secret-fixture',
      ASSISTANT_API_BASE_URL: `https://${host}/v1`,
      ASSISTANT_CHAT_MODEL: 'local-model',
      ASSISTANT_COURSE_MODEL: 'local-model',
      ASSISTANT_USER_ID: account,
    }) as unknown as Env;
  const setup = (
    host: string,
    chatReply: (body: Record<string, unknown>) => Response,
  ) => {
    const paths: string[] = [];
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const { pathname } = new URL(request.url);
        if (pathname === '/auth/v1/user')
          return Response.json({
            id:
              request.headers.get('authorization') === 'Bearer owner'
                ? account
                : 'someone-else',
          });
        paths.push(pathname);
        if (pathname === '/key/info')
          return Response.json({
            info: {
              spend: 1.5,
              max_budget: 5,
              budget_reset_at: '2027-01-01T00:00:00Z',
            },
          });
        if (pathname === '/v1/model/info')
          return Response.json({
            data: [
              {
                model_name: 'alias.complex-claude',
                model_info: {
                  mode: 'chat',
                  input_cost_per_token: 0.0000044,
                  output_cost_per_token: 0.000022,
                },
              },
              {
                model_name: 'alias.complex-local',
                model_info: {
                  input_cost_per_token: 0,
                  output_cost_per_token: 0,
                },
              },
            ],
          });
        return chatReply(await request.json());
      },
    );
    const send = (method: string, body?: unknown, token = 'owner') =>
      worker.fetch(
        new Request('https://app.example/api/assistant/external', {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        env(host),
        { waitUntil: vi.fn() },
      );
    return { send, paths };
  };
  const step = {
    kind: 'external',
    system: 'Preprompt',
    prompt: 'Task',
    store: false,
  };

  it('reports credit and paid models to the owner only', async () => {
    const { send } = setup('one.example', () => Response.json({}));
    expect((await send('GET', undefined, 'other')).status).toBe(403);
    const reply = await send('GET');
    expect(await reply.json()).toEqual({
      local: 'local-model',
      models: [{ id: 'alias.complex-claude', input: 4.4, output: 22 }],
      credit: {
        limit: 5,
        spent: 1.5,
        remaining: 3.5,
        resetAt: '2027-01-01T00:00:00Z',
      },
    });
  });

  it('passes the stream on untouched and refuses unknown models', async () => {
    const bodies: Record<string, unknown>[] = [];
    const stream =
      'data: {"choices":[{"delta":{"reasoning_content":"hm"}}]}\n\ndata: [DONE]\n\n';
    const { send } = setup('two.example', (body) => {
      bodies.push(body);
      return new Response(stream, {
        headers: { 'Content-Type': 'text/event-stream', 'X-Provider': 'x' },
      });
    });
    const reply = await send('POST', {
      ...step,
      model: 'alias.complex-claude',
    });
    expect(await reply.text()).toBe(stream);
    expect(reply.headers.get('x-provider')).toBeNull();
    expect(bodies[0]).toMatchObject({
      model: 'alias.complex-claude',
      store: false,
    });
    await (await send('POST', step)).text();
    expect(bodies[1]!.model).toBe('local-model');
    expect(
      (await send('POST', { ...step, model: 'alias.unknown' })).status,
    ).toBe(400);
    expect(bodies).toHaveLength(2);
  });

  it('names a used-up budget instead of a too long message', async () => {
    const { send } = setup('three.example', () =>
      Response.json(
        {
          error: {
            message: 'Budget has been exceeded! Max budget: 0.0',
            type: 'budget_exceeded',
          },
        },
        { status: 422 },
      ),
    );
    const reply = await send('POST', {
      ...step,
      model: 'alias.complex-claude',
    });
    expect(reply.status).toBe(402);
    expect(await reply.text()).toContain('credit');
  });
});
