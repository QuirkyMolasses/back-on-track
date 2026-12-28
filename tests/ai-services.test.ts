import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  AI_PORT,
  aiAddress,
  aiPortRequestSchema,
  privatemodeEffort,
  type AiPortReply,
  type AiPortRequest,
} from '../packages/domain/src/ai-connection';
import { AGENT_PROMPT, agentRequestSchema } from '../packages/domain/src/agent';
import { assistantRequest } from '../packages/domain/src/assistant';
import {
  externalModelStatus,
  followServices,
  NO_KEY,
  removeService,
  saveService,
  serve,
  serviceModels,
} from '../apps/web/src/ai-services';
import { NO_WAY } from '../apps/web/src/direct-fetch';
import { privateContentApi } from '../apps/web/src/private-content-api';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import type { PrivateVaultController } from '../apps/web/src/private-vault-controller';

const sealed = vi.hoisted(() => ({ calls: [] as unknown[] }));
vi.mock('../apps/web/src/privatemode', () => ({
  privatemodeFetch: (key: string) => async (url: string, init: RequestInit) => {
    sealed.calls.push({ key, url, body: JSON.parse(init.body as string) });
    return Response.json({
      choices: [{ message: { content: '{"answer":"Sealed"}' } }],
    });
  },
}));

const URL_KIT = 'https://ki-toolbox.scc.kit.edu/api/v1';
const kit = {
  id: 'kit' as const,
  url: `${URL_KIT}/`,
  key: 'kit-key-fixture',
  model: 'kit-model',
  chatModel: 'kit-chat',
};
let account = '';
let vault: PrivateVaultController;
let stop = () => {};
let installed: string[] = [];
let asked: { id: string; request: AiPortRequest }[] = [];
let answer: (request: AiPortRequest) => AiPortReply[];
const page = vi.fn();

beforeEach(() => {
  account = crypto.randomUUID();
  const database = new PrivateContentDatabase(account, {
    version: 1,
    tables: {},
  });
  const api = async (path: string, method = 'GET', body?: unknown) =>
    path === '/api/integration'
      ? {
          connections: [
            { extension_id: 'other-computer' },
            { extension_id: 'revoked', revoked: true },
            { extension_id: 'here' },
          ],
        }
      : privateContentApi(database, path, method, body);
  vault = {
    ...{ account, revision: 1, listeners: new Set() },
    ...{ api, peek: (path: string) => api(path) },
  } as unknown as PrivateVaultController;
  installed = ['here', 'revoked'];
  asked = [];
  sealed.calls.length = 0;
  answer = () => [
    { type: 'head', status: 200, contentType: 'application/json' },
    {
      type: 'data',
      data: btoa(
        JSON.stringify({ choices: [{ message: { content: 'From KIT' } }] }),
      ),
    },
    { type: 'end' },
  ];
  // The page itself must never send anything.
  vi.stubGlobal('fetch', page);
  vi.stubGlobal('chrome', {
    runtime: {
      connect: (id: string, { name }: { name: string }) => {
        expect(name).toBe(AI_PORT);
        const heard = new Set<(message: unknown) => void>();
        const closed = new Set<() => void>();
        if (!installed.includes(id))
          queueMicrotask(() => closed.forEach((listener) => listener()));
        return {
          onMessage: { addListener: (l: never) => heard.add(l) },
          onDisconnect: { addListener: (l: never) => closed.add(l) },
          disconnect: vi.fn(),
          postMessage: (message: unknown) => {
            if (!installed.includes(id)) return;
            const request = aiPortRequestSchema.parse(message);
            asked.push({ id, request });
            for (const reply of answer(request))
              queueMicrotask(() =>
                heard.forEach((listener) => listener(reply)),
              );
          },
        };
      },
    },
  });
  stop = followServices(vault);
});
afterEach(() => {
  stop();
  expect(page).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});
const signal = () => new AbortController().signal;
const agent = (change: Record<string, unknown> = {}) =>
  agentRequestSchema.parse({
    ...{ kind: 'agent', system: AGENT_PROMPT, instructions: '', task: 'Go' },
    context: { global: { documents: '' }, project: { documents: '' } },
    ...{ store: false, max_tokens: 2_000 },
    ...change,
  });

it('asks for a key first, and lets the device’s own extension send the question', async () => {
  const question = assistantRequest('Hello');
  const without = await serve(account, question, signal());
  expect(await without.json()).toEqual({ error: NO_KEY });

  await saveService(vault, kit);
  const reply = await serve(account, question, signal());
  expect(await reply.json()).toEqual({ text: 'From KIT' });
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({
    id: 'here',
    request: {
      url: `${URL_KIT}/chat/completions`,
      method: 'POST',
      headers: {
        authorization: 'Bearer kit-key-fixture',
        'content-type': 'application/json',
      },
    },
  });
  expect(JSON.parse(atob(asked[0]!.request.body!))).toMatchObject({
    model: 'kit-chat',
    store: false,
  });
  expect(await serviceModels(account)).toMatchObject({
    ...{ agent: 'kit-model', agentChoices: ['kit-model', 'kit-chat'] },
  });
  // Another account's page cannot use the keys of this one.
  const foreign = await serve(crypto.randomUUID(), question, signal());
  expect(foreign.status).toBe(503);

  await removeService(vault, 'kit');
  expect((await serve(account, question, signal())).status).toBe(503);
});

it('says what is missing instead of taking another way', async () => {
  await saveService(vault, kit);
  const problem = async () => {
    const reply = await serve(account, assistantRequest('Hello'), signal());
    expect(reply.status).toBe(503);
    return ((await reply.json()) as { error: string }).error;
  };
  installed = [];
  expect(await problem()).toBe(NO_WAY);
  installed = ['here'];
  answer = () => [{ type: 'error', reason: 'permission' }];
  expect(await problem()).toContain('Allow web access');
});

it('answers with Privatemode only when it was picked, with its own key', async () => {
  await saveService(vault, kit);
  const missing = await serve(
    account,
    agent({ model: 'glm-latest' }),
    signal(),
  );
  expect(await missing.json()).toEqual({ error: NO_KEY });
  await saveService(vault, { id: 'privatemode', key: 'sealed-key-fixture' });
  const reply = await serve(
    account,
    agent({ model: 'glm-latest', effort: 'medium' }),
    signal(),
  );
  expect(await reply.json()).toEqual({ answer: 'Sealed' });
  expect(sealed.calls).toMatchObject([
    {
      key: 'sealed-key-fixture',
      body: { model: 'glm-latest', reasoning_effort: 'high' },
    },
  ]);
  expect(asked).toEqual([]);
  expect(privatemodeEffort('gpt-oss-120b', 'medium')).toBe('medium');
});

it('offers what KIT lists, and all known models while it cannot', async () => {
  await saveService(vault, kit);
  answer = () => [
    { type: 'head', status: 500, contentType: '' },
    { type: 'end' },
  ];
  expect((await externalModelStatus(account)).models.length).toBeGreaterThan(1);
  answer = () => [
    { type: 'head', status: 200, contentType: 'application/json' },
    {
      type: 'data',
      data: btoa('{"data":[{"id":"alias.complex-claude"},{"id":"new"}]}'),
    },
    { type: 'end' },
  ];
  expect(await externalModelStatus(account)).toEqual({
    local: 'kit-model',
    models: [{ id: 'alias.complex-claude', input: 4.4, output: 22 }],
    credit: null,
  });
  expect(asked.at(-1)!.request).toMatchObject({ method: 'GET' });
});

it('sends keys and questions to no other address', async () => {
  for (const url of [
    'http://ki-toolbox.scc.kit.edu/api',
    'https://ki-toolbox.scc.kit.edu.evil.example/',
    'https://ki-toolbox.scc.kit.edu@evil.example/',
    'https://ki-toolbox.scc.kit.edu:8443/',
    'https://evil.example/',
  ]) {
    expect(aiAddress(url)).toBe(false);
    await expect(saveService(vault, { ...kit, url })).rejects.toThrow();
  }
});
