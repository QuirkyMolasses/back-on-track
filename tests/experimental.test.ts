// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { beforeEach, expect, it, vi } from 'vitest';
import type { AgentContext } from '../packages/domain/src/agent';
import { CURRENT, EXPERIMENTAL } from '../packages/domain/src/context-plan';
import { memoryNote } from '../packages/domain/src/memory';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import { privateContentApi } from '../apps/web/src/private-content-api';
import { translator } from '../apps/web/src/i18n';

type Sent = { task: string; context: AgentContext };
const service = vi.hoisted(() => ({
  sent: [] as unknown[],
  answer: (() => ({ answer: 'Yes.' })) as (request: never) => unknown,
}));
vi.mock('../apps/web/src/ai-services', async (original) => ({
  ...(await original<object>()),
  loadServices: async () => [
    { id: 'kit', url: 'https://kit.example', key: 'k', models: ['kit-a'] },
  ],
  serve: async (_account: string, request: unknown) => {
    service.sent.push(request);
    return Response.json(await service.answer(request as never));
  },
}));
import { ask, type Question } from '../apps/web/src/ask';
import {
  assistantNotices,
  closeConversations,
  conversation,
  experimentKey,
  openChats,
  stopTurn,
} from '../apps/web/src/assistant-runs';
import { unlockAssistant } from '../apps/web/src/assistant-store';
import { keepUp, letGo } from '../apps/web/src/experimental';

const account = '11111111-1111-4111-8111-111111111111';
const main = `${account}|personal`;
const at = '2026-12-30T10:00:00.000Z';
const sent = () => service.sent as Sent[];
let wanted: Question;
let database: PrivateContentDatabase;
beforeEach(async () => {
  closeConversations(account);
  service.sent = [];
  service.answer = () => ({ answer: 'Yes.' });
  const key = await unlockAssistant(account, 'chat test password');
  database = new PrivateContentDatabase(account, {
    version: 1,
    tables: {
      memory_notes: Array.from({ length: 12 }, (_, index) =>
        memoryNote({
          ...{ id: `n${index}`, place: 'global', title: `Fact ${index}` },
          ...{ text: `Lenses ${index}.`, savedAt: at },
        }),
      ),
    },
  });
  const api = async (path: string, method = 'GET', body?: unknown) =>
    privateContentApi(database, path, method, body);
  wanted = {
    ...{ account, encryptionKey: key, scope: 'personal' },
    vault: {
      ...{ account, unlocked: true, onChange: () => () => {} },
      ...{ api, peek: (path: string) => api(path) },
      inspect: async () => ({ tables: structuredClone(database.state.tables) }),
    } as never,
    ...{ scopeName: 'Personal', today: '2027-01-01', t: translator('en') },
    ...{ projects: [], workspaces: [], questions: [] },
    reach: async () => ({
      ...{ excerpts: [], sourceNames: new Map(), sourceIds: new Map() },
    }),
  };
});
const chat = () => conversation(main);
const own = () => conversation(experimentKey(main, chat().chatId));
const say = async (question: string) => {
  const before = chat().turns.length;
  ask(main, { ...wanted, question });
  await vi.waitFor(() => expect(chat().turns).toHaveLength(before + 1));
};
const answered = (count: number) =>
  vi.waitFor(() => {
    expect(own().turns).toHaveLength(count);
    expect(own().phase).toBe('idle');
  });

it('answers with the same history its own way, and writes nothing', async () => {
  await say('What is light?');
  await say('How do lenses bend it?');
  const real = sent().at(-1)!;
  const before = JSON.stringify(database.state.tables);
  service.answer = () => ({
    answer: 'Bent.',
    notes: [{ title: 'New note', text: 'From the experiment.' }],
  });
  keepUp(main, wanted, { last: true });
  await answered(1);
  const tried = sent().at(-1)!;
  expect(tried.task).toBe(real.task);
  expect(tried.context.history).toEqual(real.context.history);
  // The lean way hands over a few of the twelve notes, the other more.
  const notes = (one: Sent) => one.context.memory!.notes.length;
  expect(notes(tried) <= 6).toBe(EXPERIMENTAL.memory);
  expect(notes(real) <= 6).toBe(CURRENT.memory);
  expect(JSON.stringify(database.state.tables)).toBe(before);
  expect(chat().turns).toHaveLength(2);
  expect(own().turns[0]).toMatchObject({
    question: 'How do lenses bend it?',
    reply: { text: 'Bent.', took: { requests: expect.any(Number) } },
  });
  // It is no chat of the user's.
  expect(openChats(account)).toEqual([]);
  expect(assistantNotices().every(({ key }) => key === main)).toBe(true);
  // Once is enough, unless it is asked for.
  const count = sent().length;
  keepUp(main, wanted, { last: true });
  expect(own().phase).toBe('idle');
  keepUp(main, wanted, { again: true });
  await answered(2);
  expect(sent().length).toBeGreaterThan(count);
});

it('answers along with the real one and stops with it', async () => {
  const release: (() => void)[] = [];
  service.answer = () =>
    new Promise((resolve) => release.push(() => resolve({ answer: 'Later.' })));
  ask(main, { ...wanted, question: 'First?' });
  await vi.waitFor(() => expect(chat().draft?.question).toBe('First?'));
  keepUp(main, wanted);
  await vi.waitFor(() => expect(release).toHaveLength(2));
  release.forEach((done) => done());
  await vi.waitFor(() => expect(chat().turns).toHaveLength(1));
  await answered(1);

  ask(main, { ...wanted, question: 'Second?' });
  await vi.waitFor(() => expect(chat().draft?.question).toBe('Second?'));
  keepUp(main, wanted);
  expect(own().phase).not.toBe('idle');
  stopTurn(main);
  keepUp(main, wanted);
  expect(own()).toMatchObject({ phase: 'idle', turns: [{}] });
  // And the first question is not asked once more for it.
  keepUp(main, wanted);
  expect(own().phase).toBe('idle');
});

it('asks nothing by itself in an old chat, and lets go when closed', async () => {
  await say('Old question?');
  const count = sent().length;
  keepUp(main, wanted);
  expect(own().phase).toBe('idle');
  expect(sent()).toHaveLength(count);
  service.answer = () => new Promise(() => {});
  keepUp(main, wanted, { last: true });
  expect(own().phase).not.toBe('idle');
  letGo(main, chat().chatId);
  expect(own().phase).toBe('idle');
  // Opened again, it is answered after all.
  service.answer = () => ({ answer: 'Now.' });
  keepUp(main, wanted, { last: true });
  await answered(1);
});
