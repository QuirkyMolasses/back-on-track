// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { expect, it, vi } from 'vitest';
import { memoryNote } from '../packages/domain/src/memory';
import { documentExcerpts } from '../apps/web/src/course-context';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import { privateContentApi } from '../apps/web/src/private-content-api';
import { translator } from '../apps/web/src/i18n';

const seen = vi.hoisted(() => ({ requests: [] as Record<string, unknown>[] }));
vi.mock('../apps/web/src/ai-services', async (original) => ({
  ...(await original<object>()),
  loadServices: async () => [
    { id: 'kit', url: 'https://kit.example', key: 'k', models: ['kit-a'] },
  ],
  serve: async (_account: string, request: Record<string, unknown>) => {
    seen.requests.push(request);
    const { task, context } = request as {
      task: string;
      context: { subagents?: unknown };
    };
    return Response.json(
      /subagent/.test(task)
        ? { answer: 'Report: cells divide.' }
        : context.subagents
          ? { answer: 'All done.' }
          : {
              answer: '…',
              open: ['note:tax', 'find:lenses'],
              notes: [{ title: 'Likes optics', text: 'Likes optics.' }],
              subagents: [{ title: 'Cells', task: 'How do cells divide?' }],
              brief: { goal: 'Learn', known: ['Lenses bend light'] },
            },
    );
  },
}));
import { ask } from '../apps/web/src/ask';
import { conversation } from '../apps/web/src/assistant-runs';
import { unlockAssistant } from '../apps/web/src/assistant-store';

const at = '2026-12-30T10:00:00.000Z';
const today = '2027-01-01';
const note = (id: string, title: string) =>
  memoryNote({
    ...{ id, place: 'global', title, text: `${title}.`, savedAt: at },
  });
const turn = (number: number) => ({
  question: `Earlier question ${number}`,
  answer: `Earlier answer ${number}. ${'Words. '.repeat(600)}`,
  ...{ sources: [], at },
});

/** A whole chat with a subagent: everything that reaches the models. */
it('asks as recorded', async () => {
  // Notes due for a review are picked by chance.
  vi.spyOn(Math, 'random').mockReturnValue(0);
  const account = '11111111-1111-4111-8111-111111111111';
  const key = await unlockAssistant(account, 'chat test password');
  const database = new PrivateContentDatabase(account, {
    version: 1,
    tables: {
      memory_notes: [note('tax', 'Tax is due in July'), note('o', 'Optics')],
      assistant_chats: [
        {
          ...{ id: '22222222-2222-4222-8222-222222222222', scope: 'personal' },
          ...{ title: 'Trains', created_at: at, updated_at: at },
          turns: [turn(1)],
        },
        {
          ...{ id: '33333333-3333-4333-8333-333333333333', scope: 'external' },
          ...{ title: 'Lens research', created_at: at, updated_at: at },
          turns: [turn(2)],
        },
      ],
    },
  });
  const vault = {
    ...{ account, unlocked: true, onChange: () => () => {} },
    peek: (path: string) => privateContentApi(database, path, 'GET'),
    api: (path: string, method: string, body?: unknown) =>
      privateContentApi(database, path, method, body),
  } as never;
  const excerpts = [
    ...documentExcerpts('Cells divide. '.repeat(1_500), 1, 'project'),
    ...documentExcerpts('Lenses bend light. '.repeat(3_000), 2, 'project'),
  ];
  const place = `${account}|personal`;
  const { chatId } = conversation(place);
  ask(place, {
    ...{ account, encryptionKey: key, vault, scope: 'personal' },
    ...{ scopeName: 'Personal', today, t: translator('en') },
    projects: [
      {
        ...{ id: '44444444-4444-4444-8444-444444444444', name: 'Thesis' },
        dates: { startDate: '2026-10-01', deadline: '2027-03-01' },
        deliverables: [
          { title: 'Draft', due: '2027-02-01', completedOn: null },
        ],
      } as never,
    ],
    workspaces: [],
    question: 'How do lenses bend light?',
    questions: [],
    before: Array.from({ length: 9 }, (_, index) => turn(index)),
    reach: async () => ({
      excerpts,
      sourceNames: new Map([
        [1, 'Biology.pdf'],
        [2, 'Lenses.pdf'],
      ]),
      sourceIds: new Map([
        [1, 'aaaaaaaa-1'],
        [2, 'bbbbbbbb-2'],
      ]),
    }),
  });
  await vi.waitFor(
    () => expect(conversation(place).turns).toHaveLength(1),
    10_000,
  );
  expect(seen.requests).toHaveLength(3);
  const day = new Date().toISOString().slice(0, 10);
  await expect(
    JSON.stringify(seen.requests, null, 1)
      .replaceAll(chatId.slice(0, 8), 'this-one')
      .replaceAll(day, 'the-day')
      .replaceAll(today, 'the-day')
      .replace(/note:(?!core|method)[0-9a-f]{8}/g, 'note:new')
      .replace(/report:[0-9a-f]{8}/g, 'report:new')
      .replace(/"input": \d+/g, '"input": 0'),
  ).toMatchFileSnapshot('fixtures/chat-unchanged.txt');
});
