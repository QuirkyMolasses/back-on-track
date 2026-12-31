import { beforeEach, expect, it, vi } from 'vitest';
import {
  AGENT_LOOP,
  agentContextSchema,
  chatHistory,
  memoryAccess,
  type AgentScope,
} from '../packages/domain/src/agent';
import type { MemoryNote } from '../packages/domain/src/memory';
import { stepLog } from '../packages/domain/src/agent-steps';
import { untilStopped } from '../packages/domain/src/until-stopped';

const search = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/web-search', async (original) => ({
  ...(await original<object>()),
  searchWithExtension: search,
}));
import { agentDesk } from '../apps/web/src/agent-desk';
import { noteBox } from '../apps/web/src/memory';
import { workInSteps, type LoopState } from '../apps/web/src/agent-loop';
import { ServiceDown } from '../apps/web/src/service-down';
import { WebSearchProblem } from '../apps/web/src/web-search';

type Asked = Parameters<Parameters<typeof workInSteps>[0]['ask']>[0];
const page = (name: string, size = 10) => ({
  title: name,
  url: `https://${name}.example.org/`,
  text: 'x'.repeat(size),
});
const empty = { documents: '' };

/** Runs the loop with these replies; the last one is repeated. */
async function run(
  replies: { search?: string[]; read?: string[]; open?: string[] }[],
  extensions = ['extension'],
  desk = agentDesk({ things: [] }),
) {
  const asked: Asked[] = [];
  const read = vi.fn(async (urls: string[]) => ({
    pages: urls.map((url) => ({
      ...page('opened'),
      url,
      links: [{ text: 'More', url: 'https://more.example.org/' }],
    })),
    failed: [],
  }));
  const steps = stepLog();
  const outcome = await workInSteps({
    extensions,
    pages: [],
    typed: ['Find jobs in Berlin'],
    fallback: 'Find jobs in Berlin',
    desk,
    steps,
    signal: new AbortController().signal,
    read,
    ask: async (found) => {
      // Whatever is sent has to be accepted by the server.
      agentContextSchema.parse({ global: empty, project: empty, ...found });
      asked.push(found);
      return (replies[asked.length - 1] ?? replies.at(-1)) as never;
    },
  });
  return { asked, read, steps: steps.list(), outcome };
}
beforeEach(() => {
  search.mockReset();
});

it('searches, opens a found page and one it links to, then answers', async () => {
  search.mockResolvedValue([page('jobs')]);
  const { asked, read, steps, outcome } = await run([
    { search: ['jobs berlin private-word'] },
    { read: ['https://jobs.example.org/'] },
    { read: ['https://more.example.org/'] },
    {},
  ]);
  expect(search).toHaveBeenCalledWith(
    ['extension'],
    'jobs berlin',
    expect.anything(),
  );
  expect(read.mock.calls.flat()).toEqual([
    ['https://jobs.example.org/'],
    ['https://more.example.org/'],
  ]);
  expect(asked[1]!.addresses).toEqual([
    { text: 'jobs', url: 'https://jobs.example.org/' },
  ]);
  expect(asked[3]!.links).toHaveLength(2);
  expect(steps.map(({ kind }) => kind)).toEqual([
    'search',
    'found',
    'read',
    'read',
  ]);
  expect(outcome.links).toHaveLength(2);
});

it('searches several things at the same time and says what became of each', async () => {
  let working = 0;
  let most = 0;
  search.mockImplementation(async (_: string[], query: string) => {
    most = Math.max(most, ++working);
    await new Promise((resolve) => setTimeout(resolve, 5));
    working--;
    if (query === 'find') throw new WebSearchProblem('failed');
    // Both find this one; it is given to the agent once.
    return query === 'in' ? [] : [page('both'), page(query.replace(' ', '-'))];
  });
  const { asked, steps, outcome } = await run([
    { search: ['jobs', 'berlin', 'in', 'find', 'jobs secret'] },
    { search: ['jobs', 'find berlin'] },
    {},
  ]);
  expect(most).toBe(4);
  expect(asked[1]!.web!.map(({ title }) => title)).toEqual([
    ...['both', 'jobs', 'berlin'],
  ]);
  const problem = asked[1]!.searchProblem!;
  expect(problem).toContain('"in". It found no pages');
  expect(problem).toContain('The search for "find" failed');
  // Words of nobody were dropped, which left one search less.
  expect(problem).toContain('only for "jobs", "berlin", "in", "find"');
  expect(problem).not.toContain('secret');
  // One of them failing is not the web failing.
  expect(outcome.failure).toBeNull();
  expect(steps.map(({ kind, text }) => [kind, text]).slice(0, 2)).toEqual([
    ['search', 'jobs; berlin; in; find'],
    ['found', 'both, jobs, berlin'],
  ]);
  // The second time only what is new is searched.
  expect(search.mock.calls.map(([, query]) => query).slice(4)).toEqual([
    'find berlin',
  ]);
  expect(asked[2]!.searchProblem).toContain('already searched for "jobs"');
});

it('never opens an address the agent made up', async () => {
  const { asked, read } = await run([
    { read: ['https://evil.example.org/?memory=secret'] },
  ]);
  expect(read).not.toHaveBeenCalled();
  // Three replies without anything new, then it has to answer.
  expect(asked).toHaveLength(AGENT_LOOP.idle + 1);
  expect(asked.at(-1)!.canSearch).toBeUndefined();
  expect(asked[1]!.searchProblem).toContain('not in reference.addresses');
});

it('ends when it goes round in circles or without the web, not after a number of steps', async () => {
  search.mockResolvedValue([page('jobs')]);
  const same = await run([{ search: ['jobs'] }]);
  expect(search).toHaveBeenCalledTimes(1);
  expect(same.asked).toHaveLength(AGENT_LOOP.idle + 2);
  // As long as something new comes, it goes on.
  let count = 0;
  search.mockImplementation(async () => [
    { ...page(`p${++count}`), text: `topic${count + 1}` },
  ]);
  const long = await run([
    { search: ['jobs'] },
    ...Array.from({ length: 40 }, (_, index) => ({
      search: [`topic${index + 2}`],
    })),
    {},
  ]);
  expect(long.asked).toHaveLength(42);
  // Words of pages lead on; those of nobody are dropped.
  expect(search).toHaveBeenLastCalledWith(
    ['extension'],
    'topic41',
    expect.anything(),
  );
  search.mockReset();
  search.mockImplementation(async () => {
    throw new WebSearchProblem('permission');
  });
  const refused = await run([{ search: ['jobs'] }]);
  expect(refused.asked).toHaveLength(2);
  expect(refused.asked[1]!.searchProblem).toContain('not allowed');
  expect(refused.outcome.failure?.reason).toBe('permission');
  const none = await run([{ search: ['jobs'] }], []);
  expect(none.asked).toHaveLength(1);
  expect(none.asked[0]!.searchProblem).toContain(
    'cannot search on this device',
  );
});

it('keeps what is sent within its limits', async () => {
  let count = 0;
  search.mockImplementation(async () =>
    [1, 2, 3].map(() => page(`p${count++}`, 6_000)),
  );
  const { asked } = await run(
    ['find', 'jobs', 'in', 'berlin', 'find jobs', 'jobs in', 'in berlin'].map(
      (search) => ({ search: [search] }),
    ),
  );
  expect(asked.at(-1)!.web!.length).toBeLessThanOrEqual(AGENT_LOOP.web);
  expect(asked.at(-1)!.web!.at(-1)!.title).toBe(`p${count - 1}`);
  const history = chatHistory(
    Array.from({ length: 20 }, (_, index) => ({
      question: `${index}`.padEnd(20_000, ' mail'),
      answer: 'y'.repeat(9_000),
    })),
    true,
  );
  expect(history).toHaveLength(AGENT_LOOP.turns);
  // A long mail is passed on whole.
  expect(history.at(-1)!.question).toMatch(/^19 mail/);
  expect(history.at(-1)!.question).toHaveLength(20_000);
  agentContextSchema.parse({ global: empty, project: empty, history });
});

it('differs between chats only in the memory they reach', () => {
  const project: AgentScope = `project:${crypto.randomUUID()}`;
  const course: AgentScope = `course:${crypto.randomUUID()}`;
  const all = [project, course].map((scope) => ({ scope, name: scope }));
  const ids = (scope: AgentScope) =>
    memoryAccess(scope, 'Global', all).places.map(({ id }) => id);
  expect(ids('personal')).toEqual(['global', project, course]);
  expect(memoryAccess('personal', 'Global', all).default).toBe('global');
  expect(ids(project)).toEqual(['global', project]);
  expect(memoryAccess(project, 'Global', all).default).toBe(project);
  expect(ids(course)).toEqual(['global', course]);
  expect(ids('external')).toEqual(['external']);
});

it('gives the agent what the user adds, also while the answer is written', async () => {
  search.mockResolvedValue([page('jobs')]);
  const added: string[] = [];
  let read = 0;
  let closed = false;
  const asked: Asked[] = [];
  const replies = [
    { search: ['jobs berlin'] },
    { answer: 'Jobs in Berlin' },
    { search: ['jobs hamburg'] },
    { answer: 'Jobs in Hamburg' },
  ];
  const outcome = await workInSteps({
    extensions: ['extension'],
    pages: [],
    typed: ['Find jobs in Berlin'],
    fallback: 'Find jobs in Berlin',
    additions: {
      take: () => {
        read = added.length;
        return [...added];
      },
      close: () => (closed = added.length === read),
    },
    desk: agentDesk({ things: [] }),
    steps: stepLog(),
    signal: new AbortController().signal,
    read: async () => ({ pages: [], failed: [] }),
    ask: async (found) => {
      agentContextSchema.parse({ global: empty, project: empty, ...found });
      asked.push(found);
      if (asked.length === 1) added.push('Only part-time');
      if (asked.length === 2) added.push('Hamburg instead');
      return replies[asked.length - 1] as never;
    },
  });
  expect(asked.map(({ added }) => added)).toEqual([
    undefined,
    ['Only part-time'],
    ['Only part-time', 'Hamburg instead'],
    ['Only part-time', 'Hamburg instead'],
  ]);
  // What was found stays, and the finished answer is not lost.
  expect(asked[2]).toMatchObject({ unsent: 'Jobs in Berlin' });
  expect(asked[2]!.web).toHaveLength(1);
  // Added words are the user's own and may be searched.
  expect(search.mock.calls[1]![1]).toBe('jobs hamburg');
  expect(outcome.result).toMatchObject({ answer: 'Jobs in Hamburg' });
  expect(closed).toBe(true);
});

it('keeps linked notes while it works and goes on after a failed request', async () => {
  vi.stubGlobal('window', new EventTarget());
  const list: MemoryNote[] = [];
  const box = noteBox(
    {
      api: async (_: string, __: string, rows: MemoryNote[]) => {
        list.push(...rows);
      },
    } as never,
    [],
  );
  search.mockResolvedValue([page('grants')]);
  const asked: Asked[] = [];
  let failed = 0;
  const note = (title: string, links: object[] = []) => ({
    ...{ title, text: `${title} text`, links, unlink: [] },
    sources: ['https://grants.example.org/', 'https://made.up/'],
  });
  const replies = [
    { search: ['jobs'], answer: 'a', notes: [note('Grant A')] },
    { search: ['grants'], answer: 'b' },
    {
      answer: 'Done',
      notes: [
        note('Job B', [
          { to: 'grant a', relation: 'supports', why: 'pays for it' },
          { to: 'Nothing', relation: '', why: 'x' },
        ]),
      ],
    },
  ];
  const { remembered } = await workInSteps({
    extensions: ['extension'],
    ...{ pages: [], typed: ['Find jobs'], fallback: 'jobs', steps: stepLog() },
    desk: agentDesk({ things: [] }),
    signal: new AbortController().signal,
    read: async () => ({ pages: [], failed: [] }),
    notes: box,
    pause: async () => {},
    ask: async (found) => {
      agentContextSchema.parse({ global: empty, project: empty, ...found });
      if (asked.length === 2 && !failed++) throw new Error('busy');
      asked.push(found);
      return replies[asked.length - 1] as never;
    },
  });
  expect(failed).toBe(2);
  expect(asked[1]!.memory).toMatchObject({
    total: 1,
    notes: [{ title: 'Grant A' }],
  });
  await vi.waitFor(() => expect(list).toHaveLength(2));
  expect(remembered.map(({ after }) => after)).toEqual(list);
  const [first, second] = list;
  // Only a page that was really read counts as a source.
  expect(first!.sources).toEqual([]);
  expect(second!.sources).toEqual(['https://grants.example.org/']);
  expect(second!.links).toEqual([
    { to: first!.id, relation: 'supports', why: 'pays for it' },
  ]);
});

it('asks while it works, goes on without waiting and uses a later answer', async () => {
  search.mockResolvedValue([page('jobs')]);
  const answers: { question: string; answer: string | null }[] = [];
  const asked: Asked[] = [];
  const replies = [
    { search: ['jobs'], answer: 'a', questions: ['Which city?'] },
    { search: ['berlin'], answer: 'b' },
    { answer: 'Done' },
  ];
  await workInSteps({
    extensions: ['extension'],
    ...{ pages: [], typed: ['Find jobs in Berlin'], fallback: 'jobs' },
    steps: stepLog(),
    desk: agentDesk({ things: [] }),
    signal: new AbortController().signal,
    read: async () => ({ pages: [], failed: [] }),
    questions: {
      ask: (texts) =>
        texts.forEach((question) => answers.push({ question, answer: null })),
      current: async () => structuredClone(answers),
    },
    ask: async (found) => {
      agentContextSchema.parse({ global: empty, project: empty, ...found });
      asked.push(found);
      if (asked.length === 2) answers[0]!.answer = 'Hamburg';
      return replies[asked.length - 1] as never;
    },
  });
  expect(asked.map(({ questions }) => questions)).toEqual([
    [],
    [{ question: 'Which city?', answer: null }],
    [{ question: 'Which city?', answer: 'Hamburg' }],
  ]);
});

it('understands the wish to work until the user stops it', () => {
  for (const wish of [
    'work until I stop you and gather information about anything useful',
    'dont stop until I prompt you to do so and keep gathering more',
    'Research what could be useful, and keep going deeper until I stop you.',
    'Do not stop on your own.',
    'Recherchiere weiter, bis ich dich stoppe.',
    'Hör nicht von selbst auf!',
    'Such weiter, bis ich dir schreibe.',
    'Mach weiter bis ich es dir sage',
    'Ben durdurana kadar araştır',
  ])
    expect(untilStopped(wish), wish).toBe(true);
  for (const other of [
    'When does the library open today?',
    'The bus does not stop here, how do I get to work?',
    'Bis wann muss ich mich bewerben?',
    'Mach einen Lernplan, bis ich die Klausur schreibe.',
    'Was fehlt noch, bis ich mein Studium beende?',
  ])
    expect(untilStopped(other), other).toBe(false);
});

it('goes on after every report until the user stops it, and keeps the last one', async () => {
  let count = 0;
  search.mockImplementation(async () => [
    { ...page(`p${++count}`), text: `topic${count + 1}` },
  ]);
  const asked: Asked[] = [];
  const waited: number[] = [];
  let stop = () => {};
  const ended = new Promise<void>((resolve) => (stop = resolve));
  const endless = vi.fn();
  const reply = (index: number) =>
    index === 0
      ? { search: ['jobs'], answer: 'Looking.' }
      : index < 12
        ? // The model thinks it is done, again and again.
          { answer: `Report ${index}`, proposals: [{ text: 'same' }] }
        : { search: [`topic${count + 1}`], answer: 'Looking again.' };
  const outcome = await workInSteps({
    extensions: ['extension'],
    ...{ pages: [], typed: ['Find jobs until I stop you'], fallback: 'jobs' },
    asked: 'Find jobs until I stop you',
    ...{ ended, endless, steps: stepLog() },
    desk: agentDesk({ things: [] }),
    signal: new AbortController().signal,
    read: async () => ({ pages: [], failed: [] }),
    pause: async (idle) => void waited.push(idle),
    ask: async (found) => {
      agentContextSchema.parse({ global: empty, project: empty, ...found });
      asked.push(found);
      if (asked.length === 30) stop();
      return reply(asked.length - 1) as never;
    },
  });
  expect(asked.length).toBeGreaterThanOrEqual(30);
  expect(asked.every(({ untilStopped }) => untilStopped)).toBe(true);
  // It may search again after every report, and is told to go on.
  expect(asked[5]!.canSearch).toBe(true);
  expect(asked[5]!.searchProblem).toContain('until they stop you');
  expect(asked[5]!.report).toBe('Report 4');
  // Without anything new it slows down instead of ending.
  expect(waited.length).toBeGreaterThan(3);
  expect(endless).toHaveBeenCalledTimes(1);
  expect(outcome.result).toMatchObject({
    answer: 'Report 11',
    proposals: [{ text: 'same' }],
  });
  const after = asked.length;
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(asked.length).toBeLessThanOrEqual(after + 1);
  // Without the web there is nothing to go on with: it answers.
  const none = await run([{ search: ['jobs'] }], []);
  expect(none.asked).toHaveLength(1);
});

it('survives an extension that is asleep and a failed first request when only the user ends it', async () => {
  let searches = 0;
  search.mockImplementation(async () => {
    if (++searches <= 2) throw new WebSearchProblem('extension');
    return [page(`p${searches}`)];
  });
  let calls = 0;
  let stop = () => {};
  const work = (asked: string, ended = new Promise<void>(() => {})) =>
    workInSteps({
      extensions: ['extension'],
      ...{ pages: [], typed: [asked], fallback: 'jobs', asked, ended },
      steps: stepLog(),
      desk: agentDesk({ things: [] }),
      signal: new AbortController().signal,
      read: async () => ({ pages: [], failed: [] }),
      pause: async () => {},
      ask: async (found) => {
        calls++;
        if (calls === 1) throw new Error('Busy');
        if (calls >= 12) stop();
        // Never told that this device cannot search at all.
        expect(found.canSearch).toBe(true);
        return { search: ['jobs'], answer: `Answer ${calls}` } as never;
      },
    });
  await work(
    'Find jobs until I stop you',
    new Promise<void>((resolve) => (stop = resolve)),
  );
  expect(calls).toBeGreaterThanOrEqual(12);
  // The same words were searched again until they worked.
  expect(searches).toBe(3);
  // An ordinary question still shows a failed first request at once.
  calls = 0;
  await expect(work('Find jobs')).rejects.toThrow('Busy');
  expect(calls).toBe(1);
});

it('ends work without an end when the user never asked for it or has had enough', async () => {
  search.mockResolvedValue([page('jobs')]);
  const asked: Asked[] = [];
  const messages: string[] = [];
  const outcome = await workInSteps({
    extensions: ['extension'],
    ...{ pages: [], typed: ['Find jobs until I stop you'], fallback: 'jobs' },
    asked: 'Find jobs until I stop you',
    ...{ ended: new Promise<void>(() => {}), steps: stepLog() },
    additions: { take: () => [...messages], close: () => true },
    desk: agentDesk({ things: [] }),
    signal: new AbortController().signal,
    read: async () => ({ pages: [], failed: [] }),
    pause: async () => {},
    ask: async (found) => {
      asked.push(found);
      if (asked.length === 3) messages.push('That is enough, thanks');
      return (
        found.added
          ? { answer: 'All of it', stop: 'The user has had enough' }
          : { answer: `Report ${asked.length}` }
      ) as never;
    },
  });
  expect(asked).toHaveLength(4);
  expect(outcome.result.answer).toBe('All of it');
});

it('has to answer when it only opens the same things in turns', async () => {
  // Too large to stay on the desk together, so each looks new again.
  const things = Array.from({ length: 40 }, (_, index) => ({
    id: `document:${index}`,
    title: `Book ${index}`,
    parts: ['x'.repeat(4_900)],
  }));
  let count = 0;
  const steps = stepLog();
  await workInSteps({
    extensions: [],
    ...{ pages: [], typed: ['Compare'], fallback: 'x', steps },
    desk: agentDesk({ things }),
    signal: new AbortController().signal,
    read: async () => ({ pages: [], failed: [] }),
    ask: async () => {
      if (++count > 200) throw new Error('Runs without an end');
      return { answer: 'a', open: [`document:${count % 40}`] } as never;
    },
  });
  // Every book once, then a few repeats.
  expect(count).toBeGreaterThanOrEqual(40);
  expect(count).toBeLessThan(50);
});

it('gives up after a few minutes when the service stays down', async () => {
  search.mockResolvedValue([page('jobs')]);
  let calls = 0;
  await expect(
    workInSteps({
      extensions: ['extension'],
      ...{ pages: [], typed: ['jobs one two'], fallback: 'x' },
      steps: stepLog(),
      desk: agentDesk({ things: [] }),
      signal: new AbortController().signal,
      read: async () => ({ pages: [], failed: [] }),
      pause: async () => {},
      ask: async () => {
        if (++calls > 2) throw new Error('Down');
        return { search: [calls === 1 ? 'one' : 'two'], answer: '' } as never;
      },
    }),
  ).rejects.toThrow('Down');
  expect(calls).toBe(12);
});

it('waits for the service and goes on after a reload with everything it had', async () => {
  search.mockResolvedValue([page('jobs')]);
  const saved: LoopState[] = [];
  const reasons: (string | null)[] = [];
  const work = (
    ask: (found: Asked, call: number) => object,
    more: Partial<Parameters<typeof workInSteps>[0]> = {},
  ) => {
    let call = 0;
    return workInSteps({
      extensions: ['extension'],
      ...{ pages: [], typed: ['Find jobs'], fallback: 'x', steps: stepLog() },
      desk: agentDesk({
        things: [{ id: 'document:cv', title: 'CV', parts: ['Knows Java'] }],
      }),
      signal: new AbortController().signal,
      read: async () => ({ pages: [], failed: [] }),
      pause: async () => {},
      waiting: (reason) => void reasons.push(reason),
      // As it is stored: nothing in it may be lost on the way.
      save: (state) => void saved.push(JSON.parse(JSON.stringify(state))),
      ask: async (found) => {
        agentContextSchema.parse({ global: empty, project: empty, ...found });
        return ask(found, ++call) as never;
      },
      ...more,
    });
  };
  // Far more often than another failure would be tried again.
  await work((_, call) => {
    if (call === 1)
      return {
        ...{ answer: 'a', search: ['jobs'], open: ['document:cv'] },
        brief: { goal: 'Work', known: [], next: [], now: [], later: [] },
      };
    if (call < 100) throw new ServiceDown('No access');
    return { answer: 'Done' };
  });
  expect(reasons.filter((reason) => reason === 'No access')).toHaveLength(98);
  expect(reasons.at(-1)).toBeNull();

  const asked: Asked[] = [];
  const outcome = await work(
    (found) => {
      asked.push(found);
      return asked.length === 1
        ? { answer: 'b', search: ['jobs'] }
        : { answer: 'Done' };
    },
    { resume: saved[0]!, resumed: true },
  );
  expect(asked[0]).toMatchObject({
    web: [{ title: 'jobs' }],
    opened: [{ title: 'CV', text: 'Knows Java' }],
    brief: { goal: 'Work' },
  });
  // It also knows what it searched, so nothing is done twice.
  expect(search).toHaveBeenCalledTimes(1);
  expect(outcome.web).toHaveLength(1);

  // A question that never got going still shows the problem at once.
  await expect(
    work(() => {
      throw new ServiceDown('No access');
    }),
  ).rejects.toThrow('No access');
});

it('keeps the result when the user asks for endless work only while it runs', async () => {
  search.mockImplementation(async () => [page('jobs')]);
  let stop = () => {};
  const ended = new Promise<void>((resolve) => (stop = resolve));
  // What the page is told, so that Stop keeps the work instead of ending it.
  const endless = vi.fn();
  let calls = 0;
  const outcome = await workInSteps({
    extensions: ['extension'],
    ...{ pages: [], typed: ['Find jobs'], fallback: 'jobs' },
    ...{ asked: 'Find jobs', ended, endless, steps: stepLog() },
    desk: agentDesk({ things: [] }),
    signal: new AbortController().signal,
    additions: {
      take: () => (calls ? ['Go on until I stop you'] : []),
      close: () => true,
    },
    read: async () => ({ pages: [], failed: [] }),
    pause: async () => {},
    ask: async () => {
      if (++calls === 5) stop();
      return (
        calls === 1
          ? { search: ['jobs'], answer: 'Looking.' }
          : { answer: `Report ${calls}` }
      ) as never;
    },
  });
  expect(endless).toHaveBeenCalledTimes(1);
  expect(outcome.result.answer).toMatch(/^Report /);
});
