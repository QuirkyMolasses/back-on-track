import { stepLog } from '../packages/domain/src/agent-steps';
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
import { shorten } from '../packages/domain/src/shorten';
import { questionsForAgent } from '../apps/web/src/assistant-questions';
import { assistantChatSchema } from '../packages/domain/src/assistant-chats';

const empty = { documents: '' };
const base: AgentContext = { global: empty, project: empty };
const note = (id: string, title: string): Openable => ({
  ...{ id: `note:${id}0000000`, title, parts: [title] },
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
    things: [cv, note('a', 'Wants 60k'), note('b', 'Likes tea')],
    brief: brief(['document:cv#2', 'document:cv#1', 'memory:a0000000']),
  });
  // Part 1 is in the reference already; older briefs say "memory".
  expect(desk.prepared).toEqual(['CV (2)', 'Wants 60k']);
  const context = desk.context();
  agentContextSchema.parse({ ...base, ...context });
  expect(context.opened).toMatchObject([
    { id: 'document:cv#2', text: 'two' },
    { id: 'note:a0000000#1', text: 'Wants 60k' },
  ]);
  expect(context.contents).toEqual([
    { id: 'document:cv', title: 'CV', parts: 3, shown: '1' },
    { id: 'note:a0000000', title: 'Wants 60k' },
    { id: 'note:b0000000', title: 'Likes tea' },
  ]);
  // Nothing the chat was not given can be opened, nor the same twice.
  expect(
    desk.open([
      'note:c0000000',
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
    things: [...many, note('a', 'Remember me')],
    brief: brief([], ['research:r/899']),
  });
  const { contents } = desk.context();
  agentContextSchema.parse({ ...base, contents });
  expect(contents![0]!.id).toBe('research:r/899');
  expect(contents!.some(({ id }) => id.startsWith('note:'))).toBe(true);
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
    desk: agentDesk({ things: [cv] }),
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
    global: { documents: 'g'.repeat(30_000) },
    project: { documents: 'p'.repeat(30_000) },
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

it('hands over the last answer whole and cuts others between words', () => {
  const answer = 'tableware '.repeat(900).trim();
  const turns = [1, 2, 3].map((n) => ({ question: `Q${n}`, answer }));
  const history = chatHistory(turns, true);
  expect(history.at(-1)!.answer).toBe(answer);
  expect(history[0]!.answer).toMatch(/ tableware …$/);
  expect(history[0]!.answer.length).toBeLessThanOrEqual(AGENT_LOOP.answer);
  agentContextSchema.parse({ ...base, history });
  // Even that one gives way before a request gets too large.
  const long = { question: 'q', answer: 'word '.repeat(4_000).trim() };
  const fitted = fitContext({ ...base, history: chatHistory([long]) }, 9_000);
  expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(9_000);
  expect(fitted.history![0]!.answer).toMatch(/ word …$/);
});

it('never breaks a line of the brief inside a word', () => {
  const read = readBrief({ goal: 'g', known: ['Lageplan '.repeat(200)] })!;
  expect(read.known[0]).toMatch(/ Lageplan …$/);
  expect(read.known[0]!.length).toBeLessThanOrEqual(BRIEF.line);
  expect(readBrief(read)).toEqual(read);
  // Something without spaces is cut all the same.
  expect(shorten('x'.repeat(50), 20)).toHaveLength(20);
  expect(shorten('fits', 4)).toBe('fits');
});

it('marks questions that are open and never leaves one out', () => {
  const asked = Array.from({ length: 40 }, (_, n) => ({
    ...{ id: `${n}`, scope: 'personal', chatId: 'c', question: `Q${n}` },
    ...{ askedAt: '2026-12-31T10:00:00.000Z', answeredAt: null },
    answer: n === 39 ? null : 'yes',
  }));
  const told = questionsForAgent(asked as never);
  expect(told).toHaveLength(30);
  expect(told[0]).toEqual({ question: 'Q39', answer: null, open: true });
  expect(told[1]).toEqual({ question: 'Q0', answer: 'yes' });
  agentContextSchema.parse({ ...base, questions: told });
});
