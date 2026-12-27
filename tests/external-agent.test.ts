import { describe, expect, it, vi, afterEach } from 'vitest';
import worker from '../apps/worker/src/index';
import type { Env } from '../apps/worker/src/env';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import { privateContentApi } from '../apps/web/src/private-content-api';
import {
  DEFAULT_EXTERNAL_SETTINGS,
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
      usage: null,
    });
  });
});
