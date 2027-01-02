// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  AI_PORT,
  aiAddress,
  aiPortRequestSchema,
  privatemodeEffort,
  type AiPortReply,
  type AiPortRequest,
} from '../packages/domain/src/ai-connection';
import { isExternal } from '../packages/domain/src/chat-models';
import { KIT_OWN_MODELS } from '../packages/domain/src/kit-models';
import { agentQuestion } from './device-service';
import {
  loadModels,
  loadServices,
  modelsLoadedAt,
  serviceWith,
  servicesNow,
  switchModel,
  externalModelStatus,
  followServices,
  NO_KEY,
  NO_VOICE,
  removeService,
  runBy,
  saveService,
  serve,
  serviceModels,
} from '../apps/web/src/ai-services';
import { NO_WAY, NO_WAY_OWN } from '../apps/web/src/direct-fetch';
import { chatModelsOf, paidModelsOf } from '../packages/domain/src/own-models';
import { isOff } from '../apps/web/src/model-pick';
import { adapted } from '../packages/domain/src/ai-service';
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
  ...{ name: 'KIT KI-Toolbox', key: 'kit-key-fixture' },
  models: ['kit-model', 'kit-chat'],
};
let account = '';
let vault: PrivateVaultController;
let vaultRows: () => unknown[];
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
  vaultRows = () => database.rows('assistant_services');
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
const agent = (change: object) => agentQuestion('Go', change);

it('asks for a key first, and lets the device’s own extension send the question', async () => {
  const question = agentQuestion('Hello');
  const without = await serve(account, question, signal());
  expect(await without.json()).toEqual({ error: NO_KEY });

  await saveService(vault, kit);
  const reply = await serve(account, question, signal());
  expect(await reply.json()).toEqual({ answer: 'From KIT' });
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
    model: 'kit-model',
    store: false,
  });
  expect(await serviceModels(account)).toMatchObject({
    ...{
      agent: 'kit-model',
      agentChoices: ['kit-model', 'kit-chat', ...KIT_OWN_MODELS],
    },
  });
  // Another account's page cannot use the keys of this one.
  const foreign = await serve(crypto.randomUUID(), question, signal());
  expect(foreign.status).toBe(503);

  await removeService(vault, 'kit');
  expect((await serve(account, question, signal())).status).toBe(503);
});

it('never answers a chat with a model of another company', async () => {
  const question = agentQuestion('Hello');
  // Saved before the settings refused it.
  await saveService(vault, {
    ...kit,
    models: ['azure.gpt-6-luna', 'alias.complex-claude'],
  });
  expect(await serviceModels(account)).toEqual({
    ...{ agent: KIT_OWN_MODELS[0], agentChoices: KIT_OWN_MODELS },
  });
  await serve(account, question, signal());
  expect(JSON.parse(atob(asked[0]!.request.body!))).toMatchObject({
    model: KIT_OWN_MODELS[0],
  });
  const named = { ...question, model: 'azure.gpt-6-luna' };
  expect((await serve(account, named, signal())).status).toBe(400);
  const others = ['google.gemini-4', 'Azure.gpt', 'alias.simple-gpt', 'aws.x'];
  expect(others.filter(isExternal)).toEqual(others);
  const fine = [...KIT_OWN_MODELS, 'kit.qwen3.5', 'kit-a', 'own:azure.gpt'];
  expect(fine.filter(isExternal)).toEqual([]);
});

it('says what is missing instead of taking another way', async () => {
  await saveService(vault, kit);
  const problem = async () => {
    const reply = await serve(account, agentQuestion('Hello'), signal());
    expect(reply.status).toBe(503);
    return ((await reply.json()) as { error: string }).error;
  };
  installed = [];
  expect(await problem()).toBe(NO_WAY);
  installed = ['here'];
  answer = () => [{ type: 'error', reason: 'permission' }];
  expect(await problem()).toContain('Allow web access');
});

it('asks Privatemode, entered as the own service, only encrypted', async () => {
  await saveService(vault, kit);
  const glm = agent({ model: 'own:glm-latest', effort: 'medium' });
  const missing = await serve(account, glm, signal());
  expect(await missing.json()).toEqual({ error: NO_KEY });
  const service = {
    ...{ id: 'own' as const, name: 'Privatemode', key: 'sealed-key-fixture' },
    models: ['glm-latest'],
  };
  // However its address is written, nothing readable leaves the device.
  for (const url of [
    'https://api.privatemode.ai/v1',
    'https://API.privatemode.ai/v1/chat/completions',
    'https://api.privatemode.ai',
    'https://api.privatemode.ai./v1/',
  ]) {
    sealed.calls.length = 0;
    await saveService(vault, { ...service, url });
    const reply = await serve(account, glm, signal());
    expect(await reply.json()).toEqual({ answer: 'Sealed' });
    expect(sealed.calls).toMatchObject([
      {
        ...{ key: 'sealed-key-fixture' },
        url: 'https://api.privatemode.ai/v1/chat/completions',
        body: { model: 'glm-latest', reasoning_effort: 'low' },
      },
    ]);
  }
  expect(asked).toEqual([]);
  expect(privatemodeEffort('gpt-oss-120b', 'medium')).toBe('medium');

  // Its list holds nothing private; the page may ask for it.
  page.mockResolvedValueOnce(Response.json({ data: [{ id: 'glm-new' }] }));
  expect(await loadModels(account, 'own')).toBe(1);
  expect(page.mock.calls).toMatchObject([
    [
      'https://api.privatemode.ai/v1/models',
      { headers: { Authorization: 'Bearer sealed-key-fixture' } },
    ],
  ]);
  expect(asked).toEqual([]);
  page.mockClear();
});

it('reads a key saved in the entry Privatemode once had', async () => {
  const saved = vaultRows();
  saved.push({ id: 'privatemode', key: 'sealed-key-fixture' });
  await loadServices();
  expect(serviceWith(servicesNow(), 'own:')).toMatchObject({
    ...{ name: 'Privatemode', key: 'sealed-key-fixture' },
    models: expect.arrayContaining(['glm-latest']),
  });
  const reply = await serve(
    account,
    agent({ model: 'own:glm-latest' }),
    signal(),
  );
  expect(await reply.json()).toEqual({ answer: 'Sealed' });
  // Another own service takes its place, and removing it brings none back.
  await saveService(vault, own);
  expect(servicesNow().map(({ key }) => key)).toEqual(['own-key-fixture']);
  await removeService(vault, 'own');
  expect(servicesNow()).toEqual([]);
});

it('saves many switches together, and what is entered right after them', async () => {
  await saveService(vault, { ...own, models: ['a', 'b', 'c', 'd', 'e'] });
  let writes = 0;
  const { api } = vault;
  vault.api = async (path: string, method?: string, body?: unknown) => {
    if (method === 'PUT') writes++;
    await new Promise((done) => setTimeout(done, 5));
    return api(path, method as never, body);
  };
  const work = ['a', 'b', 'c', 'd', 'e'].map((id) =>
    switchModel(`own:${id}`, false),
  );
  work.push(switchModel('own:c', true));
  await saveService(vault, { ...own, name: 'New name', models: ['a', 'c'] });
  await Promise.all(work);
  expect(writes).toBeLessThanOrEqual(3);
  expect(serviceWith(servicesNow(), 'own:')).toMatchObject({
    ...{ name: 'New name', off: ['a', 'b', 'd', 'e'] },
  });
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

const own = {
  ...{ id: 'own' as const, name: 'Acme', key: 'own-key-fixture' },
  url: 'https://api.acme.example:8443/v1/chat/completions/',
  models: ['big-1', 'gpt-oss-120b'],
};
const says = (status: number, body: unknown): AiPortReply[] => [
  { type: 'head', status, contentType: 'application/json' },
  { type: 'data', data: btoa(JSON.stringify(body)) },
  { type: 'end' },
];

it('asks the user’s own service with its own key, also for names others use too', async () => {
  await saveService(vault, own);
  for (const model of own.models) {
    const reply = await serve(
      account,
      agent({ model: `own:${model}` }),
      signal(),
    );
    expect(await reply.json()).toEqual({ answer: 'From KIT' });
    const { url, headers, body } = asked.at(-1)!.request;
    expect(url).toBe('https://api.acme.example:8443/v1/chat/completions');
    expect(headers.authorization).toBe('Bearer own-key-fixture');
    expect(JSON.parse(atob(body!)).model).toBe(model);
  }
  expect(sealed.calls).toEqual([]);
  expect(runBy('own:big-1')).toBe('Acme');
  // Only the models that were entered.
  const other = await serve(account, agent({ model: 'own:x' }), signal());
  expect(other.status).toBe(400);
  // An extension from before this knows no such address.
  installed = [];
  const old = await serve(account, agent({ model: 'own:big-1' }), signal());
  expect(await old.json()).toEqual({ error: NO_WAY_OWN });
  installed = ['here'];
  answer = () => [
    { type: 'error', reason: 'permission', detail: 'api.acme.example:8443' },
  ];
  const asks = await serve(account, agent({ model: 'own:big-1' }), signal());
  expect(((await asks.json()) as { error: string }).error).toContain(
    'allow the AI service api.acme.example:8443',
  );
  await expect(
    saveService(vault, { ...own, url: 'http://api.acme.example/v1' }),
  ).rejects.toThrow();
});

it('loads the models of the user’s own service and keeps what is off', async () => {
  await saveService(vault, { ...own, models: ['typed'] });
  const now = () => serviceWith(servicesNow(), 'own:')!;
  answer = () =>
    says(200, { data: [{ id: 'big-1' }, { id: 'big-2' }, { id: 'embed-3' }] });
  expect(modelsLoadedAt(account, own)).toBeNull();
  expect(await loadModels(account, 'own')).toBe(3);
  expect(asked.at(-1)!.request.url).toBe(
    'https://api.acme.example:8443/v1/models',
  );
  expect(modelsLoadedAt(account, own)).not.toBeNull();
  expect(chatModelsOf(now())).toEqual(['big-1', 'big-2', 'typed']);

  // Also when switched quickly, and when it is gone from the list for a while.
  await Promise.all([
    switchModel('own:big-1', false),
    switchModel('own:big-2', false),
  ]);
  answer = () => says(200, { data: [{ id: 'big-1' }, { id: 'new' }] });
  await loadModels(account, 'own');
  expect(now().off).toEqual(['big-1', 'big-2']);
  answer = () =>
    says(200, { data: [{ id: 'big-1' }, { id: 'big-2' }, { id: 'new' }] });
  await loadModels(account, 'own');
  expect(
    ['big-1', 'big-2', 'new'].map((id) => isOff(account, `own:${id}`)),
  ).toEqual([true, true, false]);
  // Saved again right after a switch, with what the form knew before it.
  const switched = switchModel('own:new', false);
  await saveService(vault, { ...own, models: [] });
  await switched;
  expect(now().off).toEqual(['big-1', 'big-2', 'new']);
  await switchModel('own:new', true);
  await switchModel('own:big-1', true);
  expect(isOff(account, 'own:big-1')).toBe(false);

  // A listed model answers, one that is not made for chats does not.
  answer = () => says(200, { choices: [{ message: { content: 'New' } }] });
  const reply = await serve(account, agent({ model: 'own:new' }), signal());
  expect(await reply.json()).toEqual({ answer: 'New' });

  // Without a list, or when it fails, the last one stays.
  const before = now().listed;
  for (const reply of [says(404, {}), says(200, { data: [] })]) {
    answer = () => reply;
    expect(await loadModels(account, 'own')).toBeNull();
  }
  answer = () => says(401, {});
  await expect(loadModels(account, 'own')).rejects.toThrow('refused this key');
  answer = () => says(500, {});
  await expect(loadModels(account, 'own')).rejects.toThrow('HTTP 500');
  expect(now().listed).toEqual(before);
});

it('renews the list by itself, but only where it was loaded before', async () => {
  await saveService(vault, own);
  answer = () => says(200, { data: [{ id: 'big-1' }] });
  window.dispatchEvent(new Event('focus'));
  await new Promise((done) => setTimeout(done, 20));
  expect(asked).toHaveLength(0);
  await loadModels(account, 'own');
  window.dispatchEvent(new Event('focus'));
  await new Promise((done) => setTimeout(done, 20));
  expect(asked).toHaveLength(1);
  localStorage.setItem(
    `back-on-track:own-models:${account}`,
    JSON.stringify({ url: own.url, at: Date.now() - 13 * 3_600_000 }),
  );
  answer = () => says(200, { data: [{ id: 'big-1' }, { id: 'big-9' }] });
  window.dispatchEvent(new Event('focus'));
  await vi.waitFor(() =>
    expect(serviceWith(servicesNow(), 'own:')!.listed).toHaveLength(2),
  );
  expect(asked).toHaveLength(2);
});

it('leaves out what a service does not know, as its refusal names it', async () => {
  const body = {
    ...{ model: 'm', store: false, max_tokens: 64_000 },
    ...{ reasoning_effort: 'medium', stream_options: {} },
  };
  expect(
    adapted(body, "Unsupported 'max_tokens'. Use 'max_completion_tokens'."),
  ).toMatchObject({ max_completion_tokens: 64_000 });
  expect(
    adapted(
      body,
      'max_tokens is too large: 64000. This model supports at most 16384 completion tokens, whereas you provided 64000.',
    ),
  ).toMatchObject({ max_tokens: 16_384 });
  // A question that is too long has to become shorter instead.
  expect(
    adapted(body, 'maximum context length is 8192 tokens, see max_tokens'),
  ).toBeNull();
  expect(adapted(body, 'reasoning_effort: unknown')).toMatchObject({
    reasoning_effort: 'low',
  });
  expect(
    adapted({ ...body, reasoning_effort: 'high' }, 'reasoning_effort'),
  ).not.toHaveProperty('reasoning_effort');
  expect(adapted(body, 'Extra inputs: store')).not.toHaveProperty('store');
  expect(adapted(body, 'Something else')).toBeNull();

  await saveService(vault, own);
  const refusals = [
    "Use 'max_completion_tokens' instead of 'max_tokens'",
    'Unknown parameter: store',
  ];
  answer = () => {
    const message = refusals.shift();
    return message
      ? says(400, { error: { message } })
      : says(200, { choices: [{ message: { content: 'Fits' } }] });
  };
  const reply = await serve(account, agent({ model: 'own:big-1' }), signal());
  expect(await reply.json()).toEqual({ answer: 'Fits' });
  const last = JSON.parse(atob(asked.at(-1)!.request.body!));
  expect(last).toHaveProperty('max_completion_tokens');
  expect(last).not.toHaveProperty('max_tokens');
  expect(last).not.toHaveProperty('store');
  // It is not tried in vain again with every step.
  const before = asked.length;
  await serve(account, agent({ model: 'own:big-1' }), signal());
  expect(asked).toHaveLength(before + 1);
  expect(JSON.parse(atob(asked.at(-1)!.request.body!))).toEqual(last);
});

it('keeps any number of APIs, each with its own key, models and switches', async () => {
  const more = {
    ...{ id: 'own-ab12', name: 'Second', key: 'second-key-fixture' },
    ...{ url: 'https://second.example/v1', models: ['big-1', 'voice-chat'] },
    ...{ transcriptionModel: 'hear-1', speechModel: 'say-1' },
  };
  const third = { ...more, id: 'own-cd34', name: 'Third', url: own.url };
  for (const one of [own, more, third, kit]) await saveService(vault, one);
  const ids = () => servicesNow().map(({ id }) => id);
  expect(ids()).toEqual(['own', 'own-ab12', 'own-cd34', 'kit']);
  const ask = async (model?: string) => {
    await serve(account, agent(model ? { model } : {}), signal());
    const { url, headers, body } = asked.at(-1)!.request;
    const sent = JSON.parse(atob(body!)) as { model: string };
    return [new URL(url).hostname, headers.authorization, sent.model];
  };
  expect(await ask('own-ab12:big-1')).toEqual([
    ...['second.example', 'Bearer second-key-fixture', 'big-1'],
  ]);
  expect((await ask('alias.medium-local'))[0]).toBe('ki-toolbox.scc.kit.edu');
  expect(runBy('own-ab12:big-1')).toBe('Second');

  // The same name at another one stays on, and nothing changes its place.
  await Promise.all([
    switchModel('own:big-1', false),
    switchModel('own-ab12:voice-chat', false),
    switchModel('kit-model', false),
  ]);
  expect(
    ['own:big-1', 'own-ab12:big-1', 'own-ab12:voice-chat', 'kit-model'].map(
      (id) => isOff(account, id),
    ),
  ).toEqual([true, false, true, true]);
  expect(ids()).toEqual(['own', 'own-ab12', 'own-cd34', 'kit']);
  // Where nothing is picked, the first model that is on answers.
  expect((await ask())[2]).toBe('gpt-oss-120b');

  // Voice goes to the first one with a model for it.
  await serve(account, { kind: 'speech', input: 'Hello' }, signal());
  const spoken = asked.at(-1)!.request;
  expect(spoken.url).toBe('https://second.example/v1/audio/speech');
  expect(JSON.parse(atob(spoken.body!))).toMatchObject({ model: 'say-1' });

  await removeService(vault, 'own-ab12');
  expect(ids()).toEqual(['own', 'own-cd34', 'kit']);
  const gone = await serve(
    ...([account, agent({ model: 'own-ab12:big-1' }), signal()] as const),
  );
  expect(await gone.json()).toEqual({ error: NO_KEY });
  // KIT's rules cannot be passed by under another entry.
  await expect(saveService(vault, { ...own, url: kit.url })).rejects.toThrow();
});

it('works without KIT, with any other API alone', async () => {
  await saveService(vault, own);
  const reply = await serve(account, agentQuestion('Hello'), signal());
  expect(reply.status).toBe(200);
  expect(asked.at(-1)!.request.headers.authorization).toBe(
    'Bearer own-key-fixture',
  );
  expect(await serviceModels(account)).toEqual({
    agent: 'own:big-1',
    agentChoices: ['own:big-1', 'own:gpt-oss-120b'],
  });
  const before = asked.length;
  const voice = await serve(account, { kind: 'speech', input: 'Hi' }, signal());
  expect(await voice.json()).toEqual({ error: NO_VOICE });
  expect(asked).toHaveLength(before);
});

it('takes over what was saved with one entry for KIT and one for another API', async () => {
  const earlier = vaultRows();
  earlier.push(own, {
    ...{ id: 'kit', url: kit.url, key: kit.key },
    ...{ model: 'kit-model', chatModel: 'kit-chat', speechModel: 'kit-voice' },
  });
  await loadServices();
  // KIT answered unless told otherwise, and still does.
  expect(servicesNow()).toEqual([{ ...kit, speechModel: 'kit-voice' }, own]);
  await switchModel('own:big-1', false);
  expect(servicesNow()).toMatchObject([{ id: 'kit' }, { off: ['big-1'] }]);
  // The version before finds its entries as they were, until one is removed.
  expect(vaultRows()).toHaveLength(2);
  await removeService(vault, 'kit');
  expect(servicesNow().map(({ id }) => id)).toEqual(['own']);
  expect(vaultRows()).toMatchObject([{ id: 'own' }]);
});

it('loads the list of KIT like any other, and keeps other companies apart', async () => {
  await saveService(vault, { ...kit, models: [] });
  answer = () =>
    says(200, {
      data: [
        ...['kit.qwen3.5', 'alias.complex-claude', 'azure.new'],
        ...['unknown', 'kit.bge-m3-embed'],
      ].map((id) => ({ id })),
    });
  expect(await loadModels(account, 'kit')).toBe(5);
  const now = serviceWith(servicesNow(), 'kit-model')!;
  expect(chatModelsOf(now)).toEqual([...KIT_OWN_MODELS, 'kit.qwen3.5']);
  expect(paidModelsOf(now)).toEqual(['alias.complex-claude']);
});
