// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import { memoryNote } from '../packages/domain/src/memory';
import { CURRENT, LEAN } from '../packages/domain/src/context-plan';
import {
  remaining,
  type Experiment,
  type TestTask,
} from '../packages/domain/src/experiment';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import { privateContentApi } from '../apps/web/src/private-content-api';
import { translator } from '../apps/web/src/i18n';

type Sent = { model?: string; task: string; context: Record<string, unknown> };
const seen = vi.hoisted(() => ({
  requests: [] as never[],
  searches: [] as string[],
  reply: null as null | ((request: never) => object),
  usage: undefined as object | undefined,
}));
vi.mock('../apps/web/src/ai-services', async (original) => {
  const service = {
    ...{ id: 'own', url: 'https://own.example/v1', key: 'k', name: 'Acme' },
    ...{ models: ['a', 'b'], found: [], off: [] },
  };
  return {
    ...(await original<object>()),
    loadServices: async () => [service],
    servicesNow: () => [service],
    ownService: () => service,
    serve: async (_account: string, request: never) => {
      seen.requests.push(request);
      return Response.json(
        seen.reply!(request),
        seen.usage && {
          headers: {
            'X-Request-Measure': JSON.stringify({
              tries: 1,
              usage: seen.usage,
            }),
          },
        },
      );
    },
  };
});
vi.mock('../apps/web/src/web-search', async (original) => ({
  ...(await original<object>()),
  webReaders: async () => ['extension'],
  searchWithExtension: async (_ids: string[], query: string) => {
    seen.searches.push(query);
    return [
      { title: 'Optics', url: 'https://optics.example/', text: 'Light.' },
    ];
  },
}));
import {
  experimentList,
  firstRequest,
  modelsForAll,
  runList,
  startExperiment,
} from '../apps/web/src/experiments';
import { ask } from '../apps/web/src/ask';
import { conversation } from '../apps/web/src/assistant-runs';
import {
  backToCurrent,
  choiceList,
  putToUse,
} from '../apps/web/src/context-choices';
import { takeState } from '../apps/web/src/experiment-state';
import { unlockAssistant } from '../apps/web/src/assistant-store';

const at = '2027-01-01T10:00:00.000Z';
const account = '11111111-1111-4111-8111-111111111111';
const chatId = '33333333-3333-4333-8333-333333333333';
const t = translator('en');
const task: TestTask = {
  ...{ id: '55555555-5555-4555-8555-555555555555', title: 'Lenses' },
  ...{ question: 'How do lenses bend light?', scope: 'personal' },
  ...{ place: 'Personal', documents: null, expected: '', points: [] },
  before: [{ question: 'Hello', answer: 'Hi.' }],
  ...{ source: { chat: chatId, turn: 1 }, updatedAt: at },
};
const experiment = (more: Partial<Experiment> = {}): Experiment => ({
  ...{ id: crypto.randomUUID(), createdAt: at, updatedAt: at, tasks: [task] },
  arms: [
    {
      variant: { id: 'current', name: 'Current', plan: CURRENT },
      model: 'own:a',
    },
    { variant: { id: 'lean', name: 'Lean', plan: LEAN }, model: 'own:a' },
  ],
  ...{ repetitions: 2, limit: {}, status: 'stopped', ...more },
});
const turn = (question: string, answer: string) => ({
  ...{ question, answer, sources: [], at },
});
async function setting() {
  const key = await unlockAssistant(account, 'experiment test password');
  const database = new PrivateContentDatabase(account, {
    version: 1,
    tables: {
      memory_notes: [
        memoryNote({
          ...{ id: 'tax', place: 'global', title: 'Tax', text: 'July.' },
          savedAt: at,
        }),
      ],
      assistant_chats: [
        {
          ...{ id: chatId, scope: 'personal', title: 'Lenses' },
          ...{ created_at: at, updated_at: at },
          turns: [turn('Hello', 'Hi.'), turn(task.question, 'THE OLD ANSWER')],
        },
      ],
      assistant_services: [{ id: 'own', key: 'SECRET' }],
    },
  });
  const writes: string[] = [];
  const api = async (path: string, method = 'GET', body?: unknown) => {
    if (method !== 'GET') writes.push(path);
    return privateContentApi(database, path, method, body);
  };
  const vault = {
    ...{ account, unlocked: true, revision: 1, listeners: new Set() },
    ...{ api, peek: (path: string) => api(path) },
    inspect: async () => ({ tables: structuredClone(database.state.tables) }),
  } as never;
  const state = await takeState({
    ...{ vault, key, tasks: [task], projects: [], workspaces: [] },
    today: '2027-01-01',
  });
  return { setting: { vault, key, t }, database, writes, state };
}
const finished = (vault: never, id: string) =>
  vi.waitFor(async () => {
    const one = (await experimentList.read(vault)).find((row) => row.id === id);
    expect(one?.status).toMatch(/done|limit|failed/);
    return one!;
  }, 15_000);
/** It notes, asks, writes a mail, searches and uses a subagent. */
const busy = (request: never) => {
  const { task, context } = request as Sent;
  if (/subagent/.test(task)) return { answer: 'Cells divide.' };
  if (context.subagents) return { answer: 'Lenses bend light.' };
  return {
    ...{ answer: '…', search: 'how lenses work' },
    notes: [{ title: 'Likes optics', text: 'Likes optics.' }],
    questions: ['Which lens do you mean?'],
    subagents: [{ title: 'Cells', task: 'How do cells divide?' }],
  };
};
const device = async () => ({
  local: JSON.stringify({ ...localStorage }),
  databases: (await indexedDB.databases()).map(({ name }) => name).sort(),
});

beforeEach(() => {
  seen.requests.length = 0;
  seen.searches.length = 0;
  seen.reply = busy;
  seen.usage = {
    input: 1_000,
    cached: null,
    output: 50,
    thinking: null,
    cost: null,
  };
});

it('changes nothing in the real data and starts every run alike', async () => {
  const { setting: own, database, writes, state } = await setting();
  expect(JSON.stringify(state)).not.toContain('SECRET');
  const before = JSON.stringify(
    [...['memory_notes', 'assistant_chats', 'assistant_services']].map(
      (name) => database.state.tables[name],
    ),
  );
  const onDevice = await device();
  const wanted = experiment();
  startExperiment(own, wanted, { prices: [], runs: [], state });
  const ended = await finished(own.vault, wanted.id);
  expect(ended).toMatchObject({ status: 'done' });
  expect(
    [...new Set(writes)].filter((path) => !path.startsWith('/api/experiments')),
  ).toEqual([]);
  expect(
    JSON.stringify(
      ['memory_notes', 'assistant_chats', 'assistant_services'].map(
        (name) => database.state.tables[name],
      ),
    ),
  ).toBe(before);
  expect(await device()).toEqual(onDevice);

  const runs = await runList.read(own.vault);
  expect(runs).toHaveLength(4);
  for (const run of runs) {
    expect(run).toMatchObject({ status: 'done', incomparable: [] });
    expect(run.answer).toContain('Lenses bend light.');
    expect(run.measured.requests.map(({ who }) => who)).toContain('subagent:1');
  }
  // The web is asked once; every later run gets the same.
  expect(new Set(seen.searches).size).toBe(seen.searches.length);
  expect(runs.filter(({ web }) => web.fresh)).toHaveLength(1);
  expect(runs.filter(({ web }) => web.reused)).toHaveLength(3);
  // No run sees the answer given then, nor what another run noted.
  const firsts = (seen.requests as Sent[]).filter(
    ({ task, context }) => !/subagent/.test(task) && !context.subagents,
  );
  const sent = JSON.stringify(firsts);
  expect(sent).not.toContain('THE OLD ANSWER');
  expect(sent).not.toContain('Likes optics');
  const same = (lean: boolean) =>
    new Set(
      firsts
        .filter((request) => 'order' in request === lean)
        .map((request) => JSON.stringify(request)),
    ).size;
  expect([same(false), same(true)]).toEqual([1, 1]);
}, 30_000);

it('estimates without sending anything', async () => {
  const { setting: own, writes, state } = await setting();
  const tokens = await firstRequest(own, state, task, experiment().arms[0]!);
  expect(tokens).toBeGreaterThan(1_000);
  expect(seen.requests).toEqual([]);
  expect(writes).toEqual([]);
});

it('ends at the spending limit and goes on where it was', async () => {
  const { setting: own, state } = await setting();
  seen.reply = () => ({ answer: 'Lenses bend light.' });
  seen.usage = {
    input: 60_000,
    cached: null,
    output: 50,
    thinking: null,
    cost: null,
  };
  const wanted = experiment({ limit: { tokens: 150_000 } });
  startExperiment(own, wanted, { prices: [], runs: [], state });
  const ended = await finished(own.vault, wanted.id);
  expect(ended.status).toBe('limit');
  const runs = await runList.read(own.vault);
  const sent = seen.requests.length;
  expect(sent).toBeLessThan(4);
  expect(runs.filter(({ status }) => status === 'done')).toHaveLength(sent);
  startExperiment(own, { ...ended, limit: {} }, { prices: [], runs });
  await vi.waitFor(async () =>
    expect(
      (await runList.read(own.vault)).filter(({ status }) => status === 'done'),
    ).toHaveLength(4),
  );
  expect(seen.requests).toHaveLength(4);
}, 30_000);

it('marks a run in which another model answered', async () => {
  const { setting: own, state } = await setting();
  seen.reply = (request) => {
    if (/b$/.test((request as Sent).model ?? '')) throw new Error('down');
    return busy(request);
  };
  const wanted = experiment({ repetitions: 1 });
  wanted.arms = wanted.arms.map((arm) => ({ ...arm, helperModel: 'own:b' }));
  startExperiment(own, wanted, { prices: [], runs: [], state });
  expect((await finished(own.vault, wanted.id)).status).toBe('done');
  const runs = await runList.read(own.vault);
  expect(runs).toHaveLength(2);
  for (const run of runs) expect(run.incomparable).toEqual(['otherModel']);
}, 30_000);

it('breaks off while the service is away, and can go on', async () => {
  const { setting: own, state } = await setting();
  seen.reply = () => {
    throw new Error('down');
  };
  const wanted = experiment();
  startExperiment(own, wanted, { prices: [], runs: [], state });
  expect(await finished(own.vault, wanted.id)).toMatchObject({
    ...{ status: 'failed', problem: 'down' },
  });
  const runs = await runList.read(own.vault);
  expect(runs).toMatchObject([{ status: 'stopped' }]);
  expect(remaining(wanted, runs)).toHaveLength(4);
}, 30_000);

it('offers no model of another company for the assistant', () => {
  for (const scope of ['personal', 'external'] as const)
    expect(
      modelsForAll(account, [scope, 'personal']).every(({ id }) =>
        id.startsWith('own:'),
      ),
    ).toBe(true);
});

it('changes only the subagents when only they were chosen', async () => {
  const { setting: own } = await setting();
  const sent = async () => {
    const key = `${account}|personal`;
    seen.requests.length = 0;
    const before = conversation(key).turns.length;
    ask(key, {
      ...{ account, encryptionKey: own.key, vault: own.vault, t },
      ...{ scope: 'personal', scopeName: 'Personal', today: '2027-01-01' },
      ...{ projects: [], workspaces: [], questions: [] },
      question: task.question,
      reach: async () => ({
        ...{ excerpts: [], sourceNames: new Map(), sourceIds: new Map() },
      }),
    });
    await vi.waitFor(
      () => expect(conversation(key).turns).toHaveLength(before + 1),
      10_000,
    );
    const lean = (request: Sent) => 'order' in request;
    const isHelper = (request: Sent) => /subagent/.test(request.task);
    const all = seen.requests as Sent[];
    return {
      agent: all.filter((one) => !isHelper(one)).some(lean),
      helper: all.filter(isHelper).some(lean),
    };
  };
  const lean = { id: 'lean', name: 'Lean', plan: LEAN };
  expect(await sent()).toEqual({ agent: false, helper: false });
  await putToUse(own.vault, lean, 'subagents');
  expect(await sent()).toEqual({ agent: false, helper: true });
  await putToUse(own.vault, lean, 'all');
  expect(await choiceList.read(own.vault)).toHaveLength(1);
  expect(await sent()).toEqual({ agent: true, helper: true });
  await backToCurrent(own.vault);
  expect(await sent()).toEqual({ agent: false, helper: false });
}, 30_000);
