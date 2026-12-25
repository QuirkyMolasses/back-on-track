import { beforeEach, expect, it, vi } from 'vitest';
import {
  AGENT_LOOP,
  agentContextSchema,
  chatHistory,
  memoryAccess,
  type AgentScope,
} from '../packages/domain/src/agent';
import { stepLog } from '../packages/domain/src/agent-steps';

const search = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/web-search', async (original) => ({
  ...(await original<object>()),
  searchWithExtension: search,
}));
import { agentDesk } from '../apps/web/src/agent-desk';
import { workInSteps } from '../apps/web/src/agent-loop';
import { WebSearchProblem } from '../apps/web/src/web-search';

type Asked = Parameters<Parameters<typeof workInSteps>[0]['ask']>[0];
const page = (name: string, size = 10) => ({
  title: name,
  url: `https://${name}.example.org/`,
  text: 'x'.repeat(size),
});
const empty = { documents: '', memory: [] };

/** Runs the loop with these replies; the last one is repeated. */
async function run(
  replies: { search?: string; read?: string[]; open?: string[] }[],
  extensions = ['extension'],
  desk = agentDesk({ things: [], memories: [], otherMemory: [] }),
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
    { search: 'jobs berlin private-word' },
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

it('never opens an address the agent made up', async () => {
  const { asked, read } = await run([
    { read: ['https://evil.example.org/?memory=secret'] },
  ]);
  expect(read).not.toHaveBeenCalled();
  expect(asked).toHaveLength(2);
  expect(asked[1]!.canSearch).toBeUndefined();
  expect(asked[1]!.searchProblem).toContain('not in reference.addresses');
});

it('ends when it repeats itself, at the limit and without the web', async () => {
  search.mockResolvedValue([page('jobs')]);
  const same = await run([{ search: 'jobs' }]);
  expect(search).toHaveBeenCalledTimes(1);
  expect(same.asked).toHaveLength(3);
  const words = ['find', 'jobs', 'in', 'berlin', 'find jobs', 'jobs in'];
  const long = await run(
    [...words, 'in berlin', 'find berlin', 'jobs berlin'].map((search) => ({
      search,
    })),
  );
  expect(long.asked).toHaveLength(AGENT_LOOP.rounds);
  expect(long.asked.at(-1)!.canSearch).toBeUndefined();
  search.mockReset();
  search.mockImplementation(async () => {
    throw new WebSearchProblem('permission');
  });
  const refused = await run([{ search: 'jobs' }]);
  expect(refused.asked).toHaveLength(2);
  expect(refused.asked[1]!.searchProblem).toContain('not allowed');
  expect(refused.outcome.failure?.reason).toBe('permission');
  const none = await run([{ search: 'jobs' }], []);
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
      (search) => ({ search }),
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
});

it('gives the agent what the user adds, also while the answer is written', async () => {
  search.mockResolvedValue([page('jobs')]);
  const added: string[] = [];
  let read = 0;
  let closed = false;
  const asked: Asked[] = [];
  const replies = [
    { search: 'jobs berlin' },
    { answer: 'Jobs in Berlin' },
    { search: 'jobs hamburg' },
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
    desk: agentDesk({ things: [], memories: [], otherMemory: [] }),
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
