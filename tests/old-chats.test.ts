import { expect, it } from 'vitest';
import {
  AGENT_BRIEF_NOTE,
  CONTENTS,
  contentsSchema,
  openedSchema,
} from '../packages/domain/src/agent-brief';
import type { AssistantChat } from '../packages/domain/src/assistant-chats';
import { agentDesk } from '../apps/web/src/agent-desk';
import { chatThings, readOldChats } from '../apps/web/src/old-chats';

const project = 'project:11111111-1111-4111-8111-111111111111' as const;
const other = 'project:22222222-2222-4222-8222-222222222222' as const;
const chat = (
  number: number,
  scope: AssistantChat['scope'],
  messages: [string, string][],
): AssistantChat => {
  const at = new Date(Date.UTC(2026, 10, 1, 12, number)).toISOString();
  return {
    id: `${String(number).padStart(8, '0')}-0000-4000-8000-000000000000`,
    ...{ scope, title: `Title ${number}`, created_at: at, updated_at: at },
    turns: messages.map(([question, answer]) => ({
      ...{ question, answer, at, sources: [] },
    })),
  };
};
const desk = (chats: AssistantChat[], scope: AssistantChat['scope']) =>
  agentDesk({
    things: chatThings(chats, scope),
    ...{ memories: [], otherMemory: [] },
  });

it('reaches only the chats of the places a chat may read', () => {
  const chats = [
    chat(1, 'personal', [['a', 'b']]),
    chat(2, project, [['a', 'b']]),
    chat(3, other, [['a', 'b']]),
    chat(4, 'external', [['a', 'b']]),
  ];
  const reached = (scope: AssistantChat['scope']) =>
    chatThings(chats, scope).map(({ id }) => id.at(-1));
  expect(reached('personal')).toEqual(['4', '3', '2', '1']);
  expect(reached(project)).toEqual(['4', '2']);
  // The external agent may use paid models: nothing private is in reach.
  expect(reached('external')).toEqual(['4']);
});

it('opens a long old chat word for word, also the one it is in', () => {
  const long = Array.from({ length: 900 }, (_, i) => `Line ${i} of a mail`);
  const old = chat(1, 'personal', [
    [long.join('\n'), 'Noted.'],
    ['And now?', 'The code word is Zitronenfalter.'],
  ]);
  const [thing] = chatThings([old], 'personal', old.id);
  expect(thing!.title).toContain('This chat');
  expect(thing!.parts.length).toBeGreaterThan(3);
  expect(thing!.parts.join('')).toContain(long.join('\n'));
  const table = desk([old], 'personal');
  const last = `${thing!.id}#${thing!.parts.length}`;
  expect(table.open([last])).toHaveLength(1);
  expect(table.context().opened![0]!.text).toContain('Zitronenfalter');
});

it('finds words in chats the table of contents has no room for', () => {
  const chats = Array.from({ length: 200 }, (_, index) =>
    chat(index, 'personal', [
      [
        index === 3 ? 'My landlord is called Brandauer' : `Question ${index}`,
        'Fine.',
      ],
    ]),
  );
  const table = desk(chats, 'personal');
  contentsSchema.parse(table.context().contents);
  expect(table.open(['find:landlord Brandauer'])).toEqual([
    '"landlord Brandauer" (1)',
  ]);
  const opened = openedSchema.parse(table.context().opened);
  expect(opened[0]!.text).toContain('chat:00000003#1');
  expect(opened[0]!.text).toContain('Brandauer');
  // Words in every chat still lead somewhere, a few at a time.
  table.open(['find:fine']);
  expect(
    table.context().opened![1]!.text.match(/chat:/g)!.length,
  ).toBeLessThanOrEqual(CONTENTS.found);
  // Other words may be tried when nothing is found, but not forever.
  const tries = ['qqa', 'qqb', 'qqc', 'qqd'].map((word) =>
    table.open([`find:${word}`]),
  );
  expect(tries.map(({ length }) => length)).toEqual([1, 1, 1, 0]);
  expect(AGENT_BRIEF_NOTE).toContain('find:');
});

it('leaves room for documents and memories next to many chats', () => {
  const chats = Array.from({ length: 200 }, (_, index) =>
    chat(index, 'personal', [['a', 'b']]),
  );
  const table = agentDesk({
    things: [
      { id: 'document:1', title: 'CV', parts: ['x'] },
      ...chatThings(chats, 'personal'),
      { id: 'research:1/1', title: 'Research', parts: ['x'] },
    ],
    memories: [
      {
        id: '33333333-3333-4333-8333-333333333333',
        ...{ kind: 'fact', text: 'Likes tea', revision: 1, place: 'global' },
      } as never,
    ],
    otherMemory: [],
  });
  const ids = table.context().contents!.map(({ id }) => id);
  expect(ids).toEqual(
    expect.arrayContaining(['document:1', 'research:1/1', 'memory:33333333']),
  );
});

it('answers without old chats when they cannot be read', async () => {
  const broken = { api: async () => Promise.reject(new Error('locked')) };
  expect(await readOldChats(broken as never, 'personal')).toEqual([]);
  const saved = chat(1, 'external', [['a', 'b']]);
  const vault = {
    api: async (path: string) =>
      path === '/api/external'
        ? { chats: [], memory: [], settings: null }
        : { chats: [saved, chat(2, 'personal', [['a', 'b']])] },
  };
  expect(await readOldChats(vault as never, 'external')).toHaveLength(1);
});
