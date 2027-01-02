import { beforeEach, expect, it, vi } from 'vitest';
import type { AgentScope } from '../packages/domain/src/agent';
import { AGENT_MODELS } from '../packages/domain/src/chat-models';
import { KIT_OWN_MODELS } from '../packages/domain/src/kit-models';
import {
  earlierServices,
  type AiService,
} from '../packages/domain/src/ai-connection';

const account = crypto.randomUUID();
const now = vi.hoisted(() => ({
  services: [] as unknown[],
  settings: { model: null as string | null },
}));
vi.mock('../apps/web/src/ai-services', async (original) => ({
  ...(await original<object>()),
  loadServices: async () => now.services,
  servicesNow: () => now.services,
  externalModelStatus: async () => ({
    ...{ local: 'kit-a', credit: null },
    models: [{ id: 'azure.gpt', input: 1, output: 10 }],
  }),
}));
vi.mock('../apps/web/src/assistant-store', async (original) => ({
  ...(await original<object>()),
  readAgentSettings: async () => now.settings,
}));
import {
  modelChoice,
  limitEffort,
  pickModel,
  type ModelWork,
} from '../apps/web/src/chat-models';

const kit = {
  ...{ id: 'kit', name: 'KIT', url: 'https://kit.example', key: 'k' },
  models: ['kit-a', 'kit-b'],
} as AiService;
const sealed = earlierServices([{ id: 'privatemode', key: 'p-fixture' }])[0]!;
const vault = {
  account,
  api: async () => ({ memory: [], settings: null }),
} as never;
const course: AgentScope = `course:${crypto.randomUUID()}`;
const start = async (scope: AgentScope, picked = '') => {
  pickModel(account, scope, picked);
  const seen: ModelWork[] = [];
  const models = await modelChoice({
    ...{ account, vault, key: {} as CryptoKey, scopes: [scope] },
    onWork: (work) => seen.push(work),
  });
  const offered = models.context()?.available.map(({ id }) => id) ?? [];
  return { models, seen, offered };
};
const used = (cost: number) => ({
  ...{ input: 0, cached: null, output: 0, thinking: null, cost },
});
beforeEach(() => {
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => kept.set(key, value),
    removeItem: (key: string) => kept.delete(key),
  });
  now.services = [kit, sealed];
});

it('offers models of other companies only to the external agent', async () => {
  const everywhere = [
    ...['kit-a', 'kit-b', ...KIT_OWN_MODELS],
    ...['own:glm-latest', 'own:glm-flash-latest', 'own:gpt-oss-120b'],
  ];
  for (const scope of ['personal', course] as const)
    expect((await start(scope)).offered).toEqual(everywhere);
  expect(new Set((await start('external')).offered)).toEqual(
    new Set([...everywhere, 'azure.gpt']),
  );
  // One picked for a course before counts no longer.
  const { models } = await start(course, 'azure.gpt');
  expect(models.now()).toBe('kit-a');
  expect(models.next(10, 10).by).toBe('kit');
  expect(models.change('azure.gpt')).toBe(false);
});

it('changes the model for the rest of a question and shows it', async () => {
  const { models, seen } = await start('personal');
  expect(models.next(10, 10).model).toBe('kit-a');
  expect(models.change('own:glm-latest')).toBe(true);
  expect(models.change('own:glm-latest')).toBe(false);
  expect(models.next(10, 10)).toMatchObject({
    ...{ model: 'own:glm-latest', by: 'own' },
  });
  expect(seen.at(-1)!.model).toBe('own:glm-latest');
  // It fails: the one before goes on, and it is not offered again.
  expect(models.failed()).toBe(true);
  expect(models.now()).toBe('kit-a');
  expect(models.change('own:glm-latest')).toBe(false);
  expect(models.failed()).toBe(false);
});

it('leaves Privatemode only when the agent decides so', async () => {
  const { models, offered } = await start('personal', 'own:gpt-oss-120b');
  expect(offered).toEqual([
    ...['kit-a', 'kit-b', ...KIT_OWN_MODELS],
    ...['own:glm-latest', 'own:glm-flash-latest', 'own:gpt-oss-120b'],
  ]);
  // The app never puts another service in its place, also when it fails.
  expect(models.failed()).toBe(false);
  // A subagent gets a small model of KIT; the agent itself stays.
  const helper = models.fork({ model: 'alias.simple-local' }, () => {});
  expect(helper.next(10, 10)).toMatchObject({
    ...{ model: 'alias.simple-local', by: 'kit' },
  });
  expect(models.next(10, 10).by).toBe('own');
  // Its model fails: it goes on with the one of the agent that sent it.
  expect(helper.failed()).toBe(true);
  expect(helper.next(10, 10)).toMatchObject({
    ...{ model: 'own:gpt-oss-120b', by: 'own' },
  });
  // There and back again.
  expect(models.change('kit-a')).toBe(true);
  expect(models.next(10, 10).by).toBe('kit');
  expect(models.change('own:glm-latest')).toBe(true);
  expect(models.next(10, 10).by).toBe('own');
  // Without a key nothing takes its place unasked either.
  now.services = [kit];
  expect((await start('personal', 'own:glm-latest')).models.now()).toBe(
    'own:glm-latest',
  );
});

it('goes back to Privatemode when a paid model gets too expensive', async () => {
  const { models } = await start('external', 'own:glm-latest');
  expect(models.change('azure.gpt')).toBe(true);
  expect(models.next(3_000_000, 100_000)).toMatchObject({
    ...{ model: 'own:glm-latest', by: 'own' },
  });
});

it('counts the cost of all subagents against one limit', async () => {
  const { models, seen } = await start('external', 'azure.gpt');
  // What is on its way counts as well: no two together go over it.
  expect(models.next(30_000, 30_000)).toMatchObject({ by: 'company' });
  const second = models.fork({}, () => {});
  expect(second.next(30_000, 30_000)).toMatchObject({ by: 'kit' });
  models.charge(used(0), 0, 0);
  const helper = models.fork({}, () => {});
  helper.next(30_000, 1_000);
  helper.charge(used(0.495), 0, 0);
  expect(seen.at(-1)).toMatchObject({ model: 'azure.gpt', cost: 0.495 });
  expect(models.next(30_000, 1_000)).toMatchObject({ by: 'kit' });
  expect(seen.at(-1)).toMatchObject({ model: 'kit-a', left: true });
});

it('lets the agent think as long as the user allows each model', async () => {
  const { models, seen } = await start('personal');
  const levels = (id: string) =>
    models.context()!.available.find((one) => one.id === id)!.efforts;
  // Without a limit the model decides until the agent takes a level.
  expect(models.next(10, 10).effort).toBeUndefined();
  expect(levels('kit-a')).toEqual(['low', 'medium', 'high']);
  expect(models.think('high')).toBe(true);
  // A limit set while it works counts from the next step on.
  limitEffort(account, 'kit-a', 'medium');
  expect(models.next(10, 10).effort).toBe('medium');
  expect(levels('kit-a')).toEqual(['low', 'medium']);
  expect(models.think('high')).toBe(false);
  expect(models.think('low')).toBe(true);
  expect(seen.at(-1)).toMatchObject({ model: 'kit-a', effort: 'low' });
  // Each model has its own, and starts with it.
  limitEffort(account, 'own:glm-latest', 'low');
  models.change('own:glm-latest');
  expect(models.next(10, 10).effort).toBe('low');
  expect(levels('own:glm-latest')).toEqual(['low']);
  expect(levels('own:glm-flash-latest')).toEqual(['low', 'high']);
  expect(models.fork({ effort: 'high' }, () => {}).effort()).toBe('low');
});

it('gives photos only to models that read them, and to the same service first', async () => {
  const { models } = await start('personal');
  models.look(true);
  expect(models.next(10, 10)).toMatchObject({
    ...{ model: 'alias.complex-local', by: 'kit' },
  });
  expect(models.context()!.available.map(({ id }) => id)).toEqual([
    ...['alias.complex-local', 'alias.medium-local', 'own:glm-flash-latest'],
  ]);
  // It cannot after all; a service that is down is no reason to give up on it.
  expect(models.failed()).toBe(true);
  expect(models.next(10, 10).model).toBe('alias.medium-local');
  // Unasked, Privatemode is not left for them.
  const own = (await start('personal', 'own:gpt-oss-120b')).models;
  own.look(true);
  expect(own.next(10, 10).model).toBe('own:glm-flash-latest');
  expect(own.failed(true)).toBe(true);
  expect(() => own.next(10, 10)).toThrow('can read the photos');
  // Nothing else could take over: the reason of the failure is the answer.
  const last = (await start('personal', 'own:glm-flash-latest')).models;
  last.look(true);
  expect(last.next(10, 10).model).toBe('own:glm-flash-latest');
  expect(last.failed()).toBe(false);
  expect(last.next(10, 10).model).toBe('own:glm-flash-latest');
  // Without photos in the question everything is as before.
  models.look(false);
  expect(models.change('own:gpt-oss-120b')).toBe(true);
});

it('uses a model that is turned off only where the user picked it', async () => {
  const { models } = await start('personal', 'own:glm-latest');
  const offered = () => models.context()!.available.map(({ id }) => id);
  expect(offered()).toContain('kit-b');
  // Also while it works.
  for (const id of ['kit-b', 'alias.medium-local', 'own:glm-latest'])
    limitEffort(account, id, 'off');
  // This is kept with the key of each service.
  now.services = [
    { ...kit, off: ['kit-b', 'alias.medium-local'] },
    { ...sealed, off: ['glm-latest'] },
  ];
  expect(offered()).not.toContain('kit-b');
  expect(models.change('kit-b')).toBe(false);
  expect(models.fork({ model: 'kit-b' }, () => {}).now()).toBe(
    'own:glm-latest',
  );
  // Picked for this place, it is not silently replaced, and can be gone back to.
  expect(models.next(10, 10)).toMatchObject({ model: 'own:glm-latest' });
  expect(models.change('kit-a')).toBe(true);
  expect(models.change('own:glm-latest')).toBe(true);
  // Elsewhere it is off, and the app takes it no more than the agent does.
  const other = (await start('personal')).models;
  expect(other.change('own:glm-latest')).toBe(false);
  other.look(true);
  expect(other.next(10, 10).model).toBe('alias.complex-local');
  // On again.
  now.services = [kit, sealed];
  expect(offered()).toContain('kit-b');
});

it('offers the user’s own service in every chat and never leaves it unasked', async () => {
  const own = {
    ...{ id: 'own', name: 'Acme', key: 'k', url: 'https://acme.example/v1' },
    models: ['big', 'azure.gpt'],
  };
  now.services = [kit, own];
  for (const scope of ['personal', course, 'external'] as const)
    expect((await start(scope)).models.context()!.available).toContainEqual(
      expect.objectContaining({ id: 'own:big', by: 'Acme' }),
    );
  const { models } = await start(course, 'own:big');
  expect(models.next(10, 10)).toMatchObject({ model: 'own:big', by: 'own' });
  // No model of another company, though one there has the same name.
  expect(models.change('own:azure.gpt')).toBe(true);
  expect(models.next(9_000_000, 10)).toMatchObject({ by: 'own' });
  expect(models.failed()).toBe(true);
  expect(models.now()).toBe('own:big');
  expect(models.failed()).toBe(false);
  // Its models read photos only if the user says so.
  models.look(true);
  expect(models.sees()).toBe(false);
  expect(() => models.next(10, 10)).toThrow('can read the photos');
  now.services = [kit, { ...own, photos: true }];
  const seeing = (await start(course, 'own:big')).models;
  seeing.look(true);
  expect(seeing.next(10, 10)).toMatchObject({ model: 'own:big' });
  // From KIT the app goes there no more than the user or the agent wants.
  now.services = [
    { ...kit, off: ['alias.medium-local', 'alias.complex-local'] },
    { ...own, photos: true },
  ];
  const from = (await start('personal')).models;
  from.look(true);
  expect(() => from.next(10, 10)).toThrow('can read the photos');
  // Taken out of the settings, it is not silently replaced either.
  now.services = [kit];
  expect((await start('personal', 'own:big')).models.now()).toBe('own:big');
});

it('leaves out models of the user’s own service that are off, and names the agent only so many', async () => {
  const own = {
    ...{ id: 'own', name: 'Acme', key: 'k', url: 'https://acme.example/v1' },
    models: [],
    listed: Array.from({ length: 200 }, (_, index) => ({
      ...{ id: `big-${index}`, use: 'chat' },
    })),
    off: ['big-0'],
  };
  now.services = [kit, own];
  const { models } = await start('personal');
  const { available } = models.context()!;
  expect(available).toHaveLength(AGENT_MODELS);
  const ids = available.map(({ id }) => id);
  expect(ids).toContain('own:big-1');
  expect(ids).not.toContain('own:big-0');
  expect(models.change('own:big-0')).toBe(false);
  // The user may pick any of them, also one that is off elsewhere.
  expect((await start('personal', 'own:big-0')).models.now()).toBe('own:big-0');
});

it('keeps what was picked and turned off while Privatemode had its own entry', async () => {
  const at = (id: string) => `back-on-track:most-effort:${account}:${id}`;
  localStorage.setItem(at('glm-flash-latest'), 'off');
  localStorage.setItem(at('gpt-oss-120b'), 'low');
  const { models } = await start('personal', 'glm-latest');
  expect(models.next(10, 10)).toMatchObject({
    ...{ model: 'own:glm-latest', by: 'own' },
  });
  expect(models.change('own:glm-flash-latest')).toBe(false);
  expect(models.change('own:gpt-oss-120b')).toBe(true);
  expect(models.effort()).toBe('low');
  // And it can be turned on again.
  await limitEffort(account, 'own:glm-flash-latest', '');
  expect(models.change('own:glm-flash-latest')).toBe(true);
  // With another service saved, KIT does not take its place either.
  now.services = [
    kit,
    { ...sealed, url: 'https://acme.example/v1', models: [] },
  ];
  expect((await start('personal', 'glm-latest')).models.now()).toBe(
    'own:glm-latest',
  );
});

it('lets the own service stand in while KIT is paused, and goes back', async () => {
  const clock = vi.spyOn(Date, 'now');
  let time = 1_800_000_000_000;
  clock.mockImplementation(() => time);
  try {
    localStorage.setItem(
      `back-on-track:most-effort:${account}:own:glm-latest`,
      'off',
    );
    const { models, seen } = await start('personal');
    expect(models.next(10, 10).by).toBe('kit');
    // A model of KIT that only answers badly is not the service being down.
    expect(models.failed()).toBe(false);
    expect(models.failed(true)).toBe(true);
    // The first one that is switched on; the user sees it.
    expect(models.next(10, 10)).toMatchObject({
      ...{ model: 'own:glm-flash-latest', by: 'own' },
    });
    expect(seen.at(-1)!.model).toBe('own:glm-flash-latest');
    time += 11 * 60_000;
    expect(models.next(10, 10).by).toBe('kit');
    // Still paused, and now the other one is down as well: it waits.
    expect(models.failed(true)).toBe(true);
    expect(models.failed(true)).toBe(false);
    expect(models.next(10, 10).by).toBe('kit');
    expect(models.failed(true)).toBe(false);
    // Later both are tried again; none of them counts as broken.
    time += 11 * 60_000;
    expect(models.failed(true)).toBe(true);
    expect(models.now()).toBe('own:glm-flash-latest');
    // Subagents on their way do it on their own.
    const helper = models.fork({ model: 'kit-b' }, () => {});
    expect(helper.failed(true)).toBe(true);
    expect(helper.next(10, 10).by).toBe('own');
    // Without such a service it waits, and that one never goes to KIT.
    const mine = (await start('personal', 'own:gpt-oss-120b')).models;
    expect(mine.failed(true)).toBe(false);
    expect(mine.next(10, 10).by).toBe('own');
    now.services = [kit];
    expect((await start('personal')).models.failed(true)).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

const api = (id: string, models: string[]) => ({
  ...{ id, name: id, key: 'k', url: `https://${id}.example/v1`, models },
});
it('lets the next API stand in for KIT when the first one is down too', async () => {
  now.services = [kit, api('own', ['a']), api('own-ab12', ['b'])];
  const { models } = await start('personal');
  expect(models.failed(true)).toBe(true);
  expect(models.next(10, 10).model).toBe('own:a');
  expect(models.failed(true)).toBe(true);
  expect(models.next(10, 10)).toMatchObject({
    ...{ model: 'own-ab12:b', by: 'own-ab12' },
  });
  // All of them: the work waits for KIT.
  expect(models.failed(true)).toBe(false);
  expect(models.next(10, 10).by).toBe('kit');
  // No other one is left for another unasked.
  const mine = (await start('personal', 'own:a')).models;
  expect(mine.failed(true)).toBe(false);
  expect(mine.now()).toBe('own:a');
});

it('names the agent models of every API, also beside one with hundreds', async () => {
  const many = Array.from({ length: 200 }, (_, index) => `m-${index}`);
  now.services = [api('own', many), api('own-ab12', ['b']), kit];
  const { models } = await start('personal');
  expect(models.now()).toBe('own:m-0');
  const ids = models.context()!.available.map(({ id }) => id);
  expect(ids).toHaveLength(AGENT_MODELS);
  expect(ids).toEqual(
    expect.arrayContaining(['own:m-0', 'own-ab12:b', 'kit-a', 'kit-b']),
  );
});

it('starts with another API when KIT is named but has no key', async () => {
  now.settings = { model: 'kit-a' };
  try {
    now.services = [api('own', ['a'])];
    expect((await start('personal')).models.now()).toBe('own:a');
    now.services = [api('own', ['a']), kit];
    expect((await start('personal')).models.now()).toBe('kit-a');
  } finally {
    now.settings = { model: null };
  }
});
