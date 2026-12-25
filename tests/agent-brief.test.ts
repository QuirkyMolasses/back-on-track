import { expect, it } from 'vitest';
import {
  agentDesk,
  openableDocuments,
  type Openable,
} from '../apps/web/src/agent-desk';
import { workInSteps } from '../apps/web/src/agent-loop';
import { CONTEXT_BUDGET, fitContext } from '../apps/web/src/context-budget';
import {
  chatRecord,
  latestBrief,
  type Conversation,
} from '../apps/web/src/assistant-runs';
import {
  BRIEF,
  CONTENTS,
  readBrief,
  type Brief,
} from '../packages/domain/src/agent-brief';
import {
  AGENT_LOOP,
  agentContextSchema,
  chatHistory,
  type AgentContext,
} from '../packages/domain/src/agent';
import { assistantChatSchema } from '../packages/domain/src/assistant-chats';
import { stepLog } from '../packages/domain/src/agent-steps';
import {
  applyToChat,
  externalChatSchema,
  externalPrompt,
  readExternalReply,
  type ExternalChat,
} from '../packages/domain/src/external-agent';

const empty = { documents: '', memory: [] };
const base: AgentContext = { global: empty, project: empty };
const memory = (id: string, text: string) => ({
  ...{ id: `${id}0000000-0000-4000-8000-000000000000`, revision: 1 },
  ...{ kind: 'fact' as const, place: 'global' as const, text },
});
const cv: Openable = {
  ...{ id: 'document:cv', title: 'CV', parts: ['one', 'two', 'three'] },
  shown: [1],
};
const brief = (now: string[], later: string[] = []): Brief =>
  readBrief({
    goal: 'Apply',
    now: [{ what: 'the CV', ids: now }],
    later: [{ when: 'letter', what: 'salary', ids: later }],
  })!;

it('reads what the model wrote and keeps what is usable', () => {
  expect(readBrief('text')).toBeUndefined();
  expect(readBrief({ known: [] })).toBeUndefined();
  const read = readBrief({
    ...{ goal: 'g'.repeat(900), known: ['a', 4, ''], next: 'none' },
    now: [{ what: 'CV' }, 'bad'],
    later: Array.from({ length: 50 }, () => ({ what: 'x', ids: ['a', 1] })),
  })!;
  expect(read.goal).toHaveLength(BRIEF.goal);
  expect(read).toMatchObject({
    ...{ known: ['a'], next: [], now: [{ what: 'CV', ids: [] }] },
  });
  expect(read.later).toHaveLength(BRIEF.needs);
  expect(read.later[0]).toEqual({ when: '', what: 'x', ids: ['a'] });
  // Storing and sending it changes nothing.
  expect(readBrief(JSON.parse(JSON.stringify(read)))).toEqual(read);
});

it('opens what the brief needs now and lists the rest', () => {
  const desk = agentDesk({
    things: [cv],
    memories: [memory('a', 'Wants 60k'), memory('b', 'Likes tea')],
    otherMemory: [],
    brief: brief(['document:cv#2', 'document:cv#1', 'memory:a0000000']),
  });
  // Part 1 is in the reference already.
  expect(desk.prepared).toEqual(['CV (2)', 'Wants 60k']);
  const context = desk.context();
  agentContextSchema.parse({ ...base, ...context });
  expect(context.opened).toMatchObject([{ id: 'document:cv#2', text: 'two' }]);
  expect(context.otherMemory).toMatchObject([{ text: 'Wants 60k' }]);
  expect(context.contents).toEqual([
    { id: 'document:cv', title: 'CV', parts: 3, shown: '1' },
    { id: 'memory:b0000000', title: 'global: Likes tea' },
  ]);
  // Nothing the chat was not given can be opened, nor the same twice.
  expect(
    desk.open([
      'memory:c0000000',
      'document:x',
      'document:cv#9',
      'document:cv#2',
    ]),
  ).toEqual([]);
});

it('keeps the contents within limits and what the brief points to in it', () => {
  const many = Array.from({ length: 900 }, (_, index) => ({
    ...{ id: `research:r/${index}`, title: 't'.repeat(100), parts: ['x'] },
  }));
  const desk = agentDesk({
    things: many,
    memories: [memory('a', 'Remember me')],
    otherMemory: [],
    brief: brief([], ['research:r/899']),
  });
  const { contents } = desk.context();
  agentContextSchema.parse({ ...base, contents });
  expect(contents![0]!.id).toBe('research:r/899');
  expect(contents!.some(({ id }) => id.startsWith('memory:'))).toBe(true);
  expect(JSON.stringify(contents).length).toBeLessThan(2 * CONTENTS.chars);
});

it('names documents by their own ids, whatever their number is', () => {
  const excerpts = [
    { text: 'a', source: 3 },
    { text: 'b', source: 3 },
  ];
  expect(
    openableDocuments(
      excerpts,
      [excerpts[1]!],
      new Map([[3, 'Notes.pdf']]),
      new Map([[3, '12345678-aaaa']]),
    ),
  ).toEqual([
    {
      id: 'document:12345678',
      title: 'Notes.pdf',
      parts: ['a', 'b'],
      shown: [2],
    },
  ]);
});

it('opens things without any web access and stops when nothing is new', async () => {
  const asked: { opened?: unknown[]; canOpen?: true }[] = [];
  const steps = stepLog();
  const replies = [
    { open: ['document:cv#3'] },
    { open: ['document:nope'] },
    {},
  ];
  await workInSteps({
    ...{ extensions: [], pages: [], typed: [], fallback: '', steps },
    desk: agentDesk({ things: [cv], memories: [], otherMemory: [] }),
    signal: new AbortController().signal,
    read: async () => ({ pages: [], failed: [] }),
    ask: async (found) => {
      agentContextSchema.parse({ ...base, ...found });
      asked.push(found);
      return replies[asked.length - 1] as never;
    },
  });
  expect(
    asked.map(({ opened = [], canOpen }) => [opened.length, canOpen]),
  ).toEqual([
    [0, true],
    [1, true],
    [1, undefined],
  ]);
  expect(steps.list()).toEqual([{ kind: 'opened', text: 'CV (3)' }]);
});

it('drops the least important first and never the brief', () => {
  const full: AgentContext = {
    global: { documents: 'g'.repeat(30_000), memory: [] },
    project: { documents: 'p'.repeat(30_000), memory: [] },
    history: [{ question: 'q', answer: 'a'.repeat(2_000) }],
    web: Array.from({ length: 6 }, (_, index) => ({
      ...{ title: 'w', url: `https://e.org/${index}`, text: 'w'.repeat(9_000) },
    })),
    contents: [{ id: 'document:a', title: 'A', shown: 'all' }],
    brief: brief([]),
  };
  expect(fitContext(full, CONTEXT_BUDGET.start)).toEqual(full);
  const fitted = fitContext(full, CONTEXT_BUDGET.least);
  expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(
    CONTEXT_BUDGET.least,
  );
  expect(fitted.global.documents).toBe('');
  // What was cut can be opened again.
  expect(fitted.contents).toEqual([{ id: 'document:a', title: 'A' }]);
  expect(fitted).toMatchObject({ brief: full.brief, history: full.history });
  expect(full.global.documents).toHaveLength(30_000);
});

it('goes further back only while a chat has no brief', () => {
  const turns = Array.from({ length: 40 }, (_, index) => ({
    ...{ question: `Q${index}`, answer: 'a'.repeat(9_000) },
  }));
  const old = chatHistory(turns);
  agentContextSchema.parse({ ...base, history: old });
  expect(old).toHaveLength(AGENT_LOOP.turns + AGENT_LOOP.older);
  expect(chatHistory(turns, true)).toHaveLength(AGENT_LOOP.turns);
});

it('keeps the brief with the chat; one that is missing leaves the last', () => {
  const at = '2026-12-25T10:00:00.000Z';
  const turns = [brief(['a']), brief(['b']), undefined].map((written) => ({
    ...{ question: 'Q', at },
    reply: {
      text: 'A',
      audio: null,
      sources: [],
      ...(written && { brief: written }),
    },
  }));
  expect(latestBrief(turns)).toEqual(brief(['b']));
  const record = assistantChatSchema.parse(
    chatRecord('personal', {
      ...{ chatId: crypto.randomUUID(), createdAt: at, turns },
    } as unknown as Conversation),
  );
  expect(record.turns[1]!.brief).toEqual(brief(['b']));
});

it('works the same way for the external agent', () => {
  const at = '2026-12-25T10:00:00.000Z';
  const chat: ExternalChat = {
    ...{ id: crypto.randomUUID(), title: 'T', created_at: at, updated_at: at },
    turns: [
      {
        question: 'Go',
        answer: '',
        at,
        done: false,
        cost: 0,
        models: [],
        log: [],
      },
    ],
    ...{ notes: [], sources: [], document: { title: '', sections: [] } },
  };
  const { text, actions } = readExternalReply(
    'I start.\n<brief>```json\n{"goal": "Thesis", "next": ["Outline"]}\n```</brief>',
  );
  expect(text).toBe('I start.');
  const next = externalChatSchema.parse(applyToChat(chat, actions));
  expect(next.brief).toMatchObject({ goal: 'Thesis', next: ['Outline'] });
  // A broken one leaves the last.
  const broken = readExternalReply('<brief>{"goal": </brief>');
  expect(applyToChat(next, broken.actions).brief).toEqual(next.brief);
  const prompt = externalPrompt({
    ...{ chat: next, memory: [], status: null, models: [], model: null },
    ...{ spent: 0, maxCost: 1, web: true, step: 2, today: '2026-12-25' },
    results: [],
  });
  expect(prompt).toContain('## Your brief\n{"goal":"Thesis"');
});
