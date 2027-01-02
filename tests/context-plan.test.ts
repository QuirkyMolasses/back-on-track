import { expect, it, vi } from 'vitest';
import {
  agentContextSchema,
  chatHistory,
  type AgentContext,
} from '../packages/domain/src/agent';
import { stepLog } from '../packages/domain/src/agent-steps';
import {
  CURRENT,
  EXPERIMENTAL,
  FULL,
  LEAN,
  type ContextPlan,
} from '../packages/domain/src/context-plan';
import { rulesFor } from '../packages/domain/src/ai-service';
import {
  LEAN_MEMORY_NOTES,
  MEMORY_NOTE,
  memoryNote,
} from '../packages/domain/src/memory';
import { orderKeeper } from '../packages/domain/src/request-order';
import { agentDesk } from '../apps/web/src/agent-desk';
import { workInSteps } from '../apps/web/src/agent-loop';
import { documentExcerpts } from '../apps/web/src/course-context';
import { handOver } from '../apps/web/src/handover';
import { noteBox } from '../apps/web/src/memory';
import { agentQuestion, askHere, fixtureProvider } from './device-service';

const at = '2026-12-30T10:00:00.000Z';
const note = (id: string, title: string, more: object = {}) =>
  memoryNote({
    ...{ id, place: 'global', title, text: `${title}.`, savedAt: at },
    ...more,
  });
const notes = [
  note('a1', 'Prefers trains', { pinned: true, type: 'preference' }),
  ...Array.from({ length: 9 }, (_, index) =>
    note(`optics${index}`, `Optics fact ${index}`),
  ),
  note('tax', 'Tax return is due in July'),
];
const vault = { api: async () => ({}) } as never;
const reach = {
  excerpts: [
    ...documentExcerpts('Cells divide. '.repeat(1_500), 1, 'project'),
    ...documentExcerpts('Lenses bend light. '.repeat(1_200), 2, 'project'),
  ],
  names: new Map([
    [1, 'Biology.pdf'],
    [2, 'Lenses.pdf'],
  ]),
  ids: new Map([
    [1, 'aaaaaaaa-1'],
    [2, 'bbbbbbbb-2'],
  ]),
  limit: 60_000,
};
const handed = (plan: ContextPlan) =>
  handOver({
    ...{ plan, reach, about: 'How do lenses bend?', chats: [] },
    question: 'How do lenses bend?',
    context: {
      today: '2027-01-01',
      projects: [
        {
          ...{ name: 'Thesis', startDate: '2026-01-01', deadline: null },
          deliverables: [],
        },
      ],
    },
    research: {
      library: { researches: [], excerpts: 'long text', memory: '- likes tea' },
      ...{ used: ['Trains'], things: [] },
    },
    mail: null,
  });

type Asked = Parameters<Parameters<typeof workInSteps>[0]['ask']>;
async function work(
  plan: ContextPlan,
  answer: (found: Asked[0], helper: Asked[1], round: number) => object,
) {
  const own = handed(plan);
  const sent: { who: string; context: AgentContext }[] = [];
  let round = 0;
  await workInSteps({
    ...{ extensions: [], pages: [], typed: ['How do optics work?'] },
    ...{ fallback: 'x', desk: agentDesk({ things: own.things }) },
    ...{ steps: stepLog(), signal: new AbortController().signal },
    read: async () => ({ pages: [], failed: [] }),
    notes: noteBox(vault, notes),
    ...{ plan, forHelper: own.forHelper },
    ask: async (found, helper) => {
      const context = agentContextSchema.parse({
        ...(helper?.context ?? own.context),
        ...found,
      });
      sent.push({ who: helper?.id ?? '', context });
      if (!helper) round++;
      return answer(found, helper, round) as never;
    },
  });
  return sent;
}

it('tries out the other way beside the one in use', () => {
  expect(Object.values(FULL).some(Boolean)).toBe(false);
  expect(Object.values(LEAN).every(Boolean)).toBe(true);
  expect(new Set([CURRENT, EXPERIMENTAL])).toEqual(new Set([FULL, LEAN]));
  expect(CURRENT).not.toEqual(EXPERIMENTAL);
});

it('hands over few excerpts and lists the rest', () => {
  const before = handed(FULL);
  const lean = handed(LEAN);
  expect(before.context).toMatchObject({
    projects: [{ name: 'Thesis' }],
    library: { excerpts: 'long text' },
  });
  const { documents } = lean.context.project;
  expect(documents.match(/\[Source \d\]/g)!.length).toBeGreaterThanOrEqual(3);
  expect(documents.match(/\[Source \d\]/g)!.length).toBeLessThanOrEqual(5);
  expect(documents).not.toContain('Cells');
  expect(before.context.project.documents.length).toBeGreaterThan(
    documents.length,
  );
  expect(lean.context).not.toHaveProperty('projects');
  expect(lean.context).not.toHaveProperty('library');
  expect(lean.context).toMatchObject({ listed: ['projects', 'library'] });
  expect(lean.things.map(({ id }) => id)).toEqual(
    expect.arrayContaining(['projects', 'library-memory', 'document:aaaaaaaa']),
  );
  expect(before.things.map(({ id }) => id)).not.toContain('projects');
});

it('keeps the last messages word for word', () => {
  const turns = Array.from({ length: 10 }, (_, index) => ({
    question: `Question ${index}`,
    answer: `${index} ${'word '.repeat(1_000)}end`,
  }));
  const lean = chatHistory(turns, true, true);
  expect(lean).toEqual(turns.slice(-3));
  // Without a summary the earlier ones are not just gone.
  const unbriefed = chatHistory(turns, false, true);
  expect(unbriefed).toHaveLength(10);
  expect(unbriefed[0]!.answer.length).toBeLessThanOrEqual(250);
});

it('hands over the core and a few notes, and lists the others', async () => {
  const [before] = await work(FULL, () => ({ answer: 'Done' }));
  const [lean] = await work({ ...FULL, memory: true }, () => ({
    answer: 'Done',
  }));
  const was = before!.context.memory!;
  const is = lean!.context.memory!;
  expect(was.pinned.map(({ id }) => id)).toContain('note:method-global');
  expect(was.notes.length).toBeGreaterThan(6);
  expect(was).not.toHaveProperty('form');
  expect(is.pinned.map(({ id }) => id)).toEqual([
    'note:core-global',
    'note:a1',
  ]);
  expect(is.notes).toHaveLength(6);
  expect(is.notes.every(({ title }) => title.startsWith('Optics'))).toBe(true);
  expect(is.method).toBe('note:method-global');
  const ids = lean!.context.contents!.map(({ id }) => id);
  expect(ids).toEqual(
    expect.arrayContaining(['note:method-global', 'note:tax', 'note:optics0']),
  );
});

it('gives subagents what fits their task, and all the same summary', async () => {
  const sent = await work(LEAN, (_found, helper, round) =>
    helper || round > 1
      ? { answer: 'Report' }
      : {
          answer: '…',
          brief: {
            ...{
              goal: 'Understand light',
              known: ['Glass is dense'],
              next: [],
            },
            ...{ now: [], later: [], questions: [], dropped: [] },
          },
          subagents: [
            { title: 'Cells', task: 'Find out how cells divide' },
            { title: 'Tax', task: 'When is the tax return due?' },
          ],
        },
  );
  const [cells, tax] = ['subagent:1', 'subagent:2'].map(
    (id) => sent.find(({ who }) => who === id)!.context,
  );
  expect(cells!.project.documents).toContain('Cells divide');
  expect(cells!.shared).toBe(tax!.shared);
  expect(cells!.shared).toContain('How do lenses bend?');
  expect(cells!.shared).toContain('Glass is dense');
  expect(tax!.memory!.notes.map(({ title }) => title)).toEqual([
    'Tax return is due in July',
  ]);
  for (const context of [cells!, tax!]) {
    expect(context.memory).toMatchObject({
      ...{ form: 'read', check: { problems: [], review: [] } },
    });
    expect(context.memory!.pinned.map(({ id }) => id)).not.toContain(
      'note:method-global',
    );
    expect(context).not.toHaveProperty('questions');
    // Everything within reach can still be opened.
    const ids = context.contents!.map(({ id }) => id);
    expect(ids).toEqual(
      expect.arrayContaining(['projects', 'document:bbbbbbbb', 'note:tax']),
    );
  }
});

it('tells the truth about the memory in every form', () => {
  expect(LEAN_MEMORY_NOTES.listed).toContain('"notes": [{"id"');
  expect(LEAN_MEMORY_NOTES.read).not.toContain('"notes": [{"id"');
  expect(MEMORY_NOTE).toContain('"notes": [{"id"');
});

const page = (number: number) => ({
  ...{ title: `Page ${number}`, url: `https://p.example/${number}` },
  text: 'text '.repeat(100),
});
const reference = (change: object) =>
  agentContextSchema.parse({
    ...{ global: { documents: '' }, project: { documents: 'Document' } },
    ...{ today: '2027-01-01', canSearch: true, canOpen: true },
    contents: [{ id: 'note:1', title: 'One' }],
    ...change,
  });

it('continues a request instead of changing its beginning', async () => {
  const sent: Record<string, unknown>[] = [];
  const provider = fixtureProvider({
    cacheSalt: 'fixture-salt',
    fetch: async (_url, init) => {
      sent.push(JSON.parse(init.body as string));
      return Response.json({
        choices: [{ message: { content: '{"answer":"Yes"}' } }],
      });
    },
  });
  const keep = orderKeeper();
  const ask = async (change: object) => {
    const request = agentQuestion('What is due?', {
      ...{ instructions: 'Be brief.', context: reference(change) },
    });
    const order = keep(rulesFor(request), request.context);
    await askHere({ ...request, order }, provider);
    const { messages } = sent.at(-1) as { messages: { content: string }[] };
    return messages[1]!.content;
  };
  const opened = [{ id: 'note:1#1', title: 'One', text: 'The note' }];
  const first = await ask({ searchProblem: 'nothing found' });
  const second = await ask({ web: [page(1)], brief: undefined });
  const third = await ask({
    ...{ web: [page(1), page(2)], opened, links: [page(3)] },
    contents: [
      { id: 'note:9', title: 'New' },
      { id: 'note:1', title: 'One' },
      { id: 'subagent:1', title: 'At work' },
    ],
  });
  const beforeNow = (text: string) =>
    text.slice(0, text.lastIndexOf('],"now":'));
  expect(second.startsWith(beforeNow(first))).toBe(true);
  expect(third.startsWith(beforeNow(second))).toBe(true);
  // Nothing is lost and nothing is there twice.
  const all = JSON.parse(third);
  const entries = all.log.map(({ in: list, id, url }: never) =>
    [list, id ?? url].filter(Boolean).join(' '),
  );
  expect(entries.filter((entry: string) => entry !== 'rules')).toEqual([
    'web https://p.example/1',
    'contents note:9',
    'web https://p.example/2',
    'links https://p.example/3',
    'opened note:1#1',
  ]);
  expect(all.reference.contents).toEqual([{ id: 'note:1', title: 'One' }]);
  expect(all.now).toEqual({
    ...{ canSearch: true, canOpen: true },
    contents: [{ id: 'subagent:1', title: 'At work' }],
  });
  expect(JSON.parse(first).now).toMatchObject({
    ...{
      searchProblem: 'nothing found',
      rules: { noResults: expect.any(String) },
    },
  });
  expect(sent[0]).toMatchObject({ cache_salt: 'fixture-salt' });
});

it('sends no cache setting without an order', async () => {
  const fetch = vi.fn(async () =>
    Response.json({ choices: [{ message: { content: '{"answer":"Yes"}' } }] }),
  );
  await askHere(
    agentQuestion('What is due?'),
    fixtureProvider({ cacheSalt: 'fixture-salt', fetch }),
  );
  const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(init.body).not.toContain('cache_salt');
});
