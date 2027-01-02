import { expect, it, vi } from 'vitest';
import { agentContextSchema } from '../packages/domain/src/agent';
import { stepLog } from '../packages/domain/src/agent-steps';
import { rulesFor } from '../packages/domain/src/ai-service';
import {
  keptReportSchema,
  reportId,
  SUBAGENTS,
  type KeptReport,
} from '../packages/domain/src/subagents';
import { agentDesk } from '../apps/web/src/agent-desk';
import { workInSteps, type LoopState } from '../apps/web/src/agent-loop';
import {
  keepReport,
  readOldChats,
  reportThings,
} from '../apps/web/src/old-chats';
import { privateContentApi } from '../apps/web/src/private-content-api';
import { PrivateContentDatabase } from '../apps/web/src/private-content-db';
import { agentQuestion } from './device-service';

const search = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/web-search', async (original) => ({
  ...(await original<object>()),
  searchWithExtension: search,
}));

type Options = Parameters<typeof workInSteps>[0];
type Found = Parameters<Options['ask']>[0];
type Helping = Parameters<Options['ask']>[1];
const empty = { documents: '' };
const page = (name: string) => ({
  ...{ title: name, text: 'cells' },
  url: `https://${name.toLowerCase()}.example.org/jobs`,
});
const brief = (known: string[]) => ({
  ...{ goal: 'Cells', known, next: [], now: [], later: [] },
  ...{ questions: [], dropped: [] },
});
async function run(
  answer: (found: Found, helper: Helping, asked: number) => object,
  change: Partial<Options> = {},
) {
  const main: Found[] = [];
  const steps = stepLog();
  const teams: string[][] = [];
  const outcome = await workInSteps({
    ...{ extensions: ['extension'], pages: [], typed: ['cells jobs again'] },
    ...{ fallback: 'cells', desk: agentDesk({ things: [] }), steps },
    signal: new AbortController().signal,
    read: async (urls) => ({
      pages: urls.map((url) => ({ url, title: 'Read', text: 'cells' })),
      failed: [],
    }),
    forHelper: (_task, _brief, team) => {
      teams.push(team);
      return { things: [], context: { global: empty, project: empty } };
    },
    ask: async (found, helper) => {
      agentContextSchema.parse({ global: empty, project: empty, ...found });
      if (!helper) main.push(found);
      return (await answer(found, helper, main.length)) as never;
    },
    ...change,
  });
  return { main, teams, outcome, steps: steps.list() };
}

it('counts what a subagent took and names what it left unopened', async () => {
  search.mockImplementation(async (_: unknown, query: string) =>
    query === 'cells'
      ? [page('Missed'), page('Named'), page('Opened')]
      : [page('Missed'), page('Named'), page('Opened'), page('Once')],
  );
  const kept: unknown[] = [];
  const { main, steps } = await run(
    (found, helper, asked) => {
      if (!helper)
        return asked === 1
          ? {
              answer: '…',
              subagents: [
                { title: 'Jobs', task: 'Find jobs', report: 'A table' },
              ],
            }
          : { answer: 'Done.' };
      helper.measure({
        model: 'a',
        usage: {
          ...{ input: 2_000, cached: 1_500, output: 100 },
          ...{ thinking: null, cost: null },
        },
      });
      expect(helper.task).toContain('Your report: A table');
      if (!found.web) return { answer: '…', search: ['cells', 'cells jobs'] };
      if (!found.links)
        return { answer: '…', read: ['https://opened.example.org/jobs'] };
      return { answer: 'None open, see named.example.org/jobs.' };
    },
    { reported: (report) => kept.push(report) },
  );
  const [report] = main[1]!.subagents!;
  expect(report!.run).toEqual({
    ...{ ended: 'done', minutes: 0, requests: 3, searches: 2, pages: 1 },
    ...{ input: 6_000, cached: 4_500, output: 300 },
    ...{ estimated: false, cost: null },
    unchecked: ['Missed — https://missed.example.org/jobs'],
  });
  expect(steps).toContainEqual({
    kind: 'reported',
    text: 'Jobs: done, 0 min, 3 requests, 2 searches, 1 pages opened, 6k tokens in (5k from the cache), 300 out',
  });
  // It is there already: listed as shown, and kept under the same id.
  expect(main[1]!.contents).toContainEqual({
    ...{ id: report!.id, title: 'Report: Jobs', shown: 'all' },
  });
  expect(kept).toMatchObject([{ title: 'Jobs', run: { searches: 2 } }]);
  expect(reportId((kept[0] as KeptReport).id)).toBe(report!.id);
});

it('lets subagents see what the others know, and open their pages', async () => {
  search.mockResolvedValue([page('Shared')]);
  let knows = () => {};
  const known = new Promise<void>((resolve) => (knows = resolve));
  let looked = () => {};
  const done = new Promise<void>((resolve) => (looked = resolve));
  const requests: Found[] = [];
  let opened: Found | undefined;
  const { teams } = await run(async (found, helper, asked) => {
    if (!helper)
      return asked === 1
        ? {
            answer: '…',
            subagents: [
              { title: 'One', task: 'Part 1' },
              { title: 'Two', task: 'Part 2' },
            ],
          }
        : { answer: 'Done.' };
    if (helper.title === 'One') {
      if (!found.web)
        return {
          ...{ answer: '…', search: ['cells'] },
          brief: brief(['The deadline is in May']),
        };
      knows();
      await done;
      return { answer: 'One is done.' };
    }
    await known;
    requests.push(found);
    if (!found.opened) {
      return {
        ...{ answer: '…', open: ['find:deadline', 'subagent:1'] },
        read: ['https://shared.example.org/jobs', 'https://made.up.example/'],
      };
    }
    opened = found;
    looked();
    return { answer: 'Two is done.' };
  });
  expect(teams).toEqual([
    ['One', 'Two'],
    ['One', 'Two'],
  ]);
  // The first request went out before the other knew anything.
  expect(requests[0]!.contents).toEqual([]);
  expect(opened!.links!.map(({ url }) => url)).toEqual([
    'https://shared.example.org/jobs',
  ]);
  expect(opened!.opened!.map(({ text }) => text).join()).toContain(
    'The deadline is in May',
  );
  expect(opened!.contents).toContainEqual({
    ...{ id: 'subagent:1', title: 'Known so far to: One' },
  });
});

it('asks the agent only when a subagent does not get on', async () => {
  vi.useFakeTimers();
  try {
    search.mockImplementation(async () => []);
    /** Requests of the agent after each number of minutes. */
    const asked = async (moves: boolean) => {
      let requests = 0;
      let round = 0;
      const typed = Array.from({ length: 60 }, (_, index) => `word${index}`);
      const work = run(
        async (_, helper) => {
          if (!helper)
            return ++requests === 1
              ? { answer: '…', subagents: [{ task: 'Long' }] }
              : { answer: 'Enough.', stopSubagents: ['all'] };
          if (!moves) return new Promise<object>(() => {});
          await new Promise((resolve) => setTimeout(resolve, 60_000));
          return { answer: '…', search: [`word${round++}`] };
        },
        { typed },
      );
      const counts: number[] = [];
      for (const minutes of [SUBAGENTS.check, SUBAGENTS.quiet]) {
        await vi.advanceTimersByTimeAsync(
          (minutes - (counts.length ? SUBAGENTS.check : 0)) * 60_000 + 500,
        );
        counts.push(requests);
      }
      await work;
      return counts;
    };
    expect((await asked(false))[0]).toBeGreaterThan(1);
    const [early, late] = await asked(true);
    expect(early).toBe(1);
    expect(late).toBeGreaterThan(1);
  } finally {
    vi.useRealTimers();
  }
});

it('goes on with work from before reports had an id or briefs a new field', async () => {
  let state: LoopState | undefined;
  await run(() => ({ answer: 'Hm', brief: brief(['a']), stop: 'x' }), {
    save: (next) => (state = structuredClone(next)),
    additions: {
      take: () => [],
      close: (
        (times) => () =>
          times++ > 0
      )(0),
    },
  });
  const earlier: Record<string, unknown> = brief(['a']);
  delete earlier.dropped;
  const { main, outcome } = await run(() => ({ answer: 'Done.' }), {
    resume: {
      ...state!,
      brief: earlier as never,
      sent: [{ title: 'Old', task: 'Old', report: 'Old report' }],
    },
  });
  expect(main[0]!.subagents).toEqual([
    { id: 'report:1', title: 'Old', text: 'Old report' },
  ]);
  expect(outcome.result.brief).toMatchObject({ known: ['a'], dropped: [] });
});

it('says what subagents get: the brief, or nothing', () => {
  const note = (canDelegate: true | 'briefed') =>
    rulesFor(
      agentQuestion('What?', {
        context: agentContextSchema.parse({
          ...{ global: empty, project: empty, canDelegate },
        }),
      }),
    ).subagents;
  expect(note(true)).toContain('know nothing of this chat');
  expect(note('briefed')).not.toContain('know nothing of this chat');
  expect(note('briefed')).toContain('reference.shared');
});

const project = 'project:11111111-1111-4111-8111-111111111111' as const;
const uuid = (number: number) =>
  `${String(number).padStart(8, '0')}-0000-4000-8000-000000000000`;
const report = (
  number: number,
  scope: KeptReport['scope'],
  chatId = uuid(900),
) =>
  keptReportSchema.parse({
    ...{ id: uuid(number), scope, chatId, title: `Report ${number}` },
    ...{ task: 'Look', text: `Found ${number}` },
    at: new Date(Date.UTC(2027, 0, 1, 0, number)).toISOString(),
  });

it('reaches only the reports of the places a chat may read', () => {
  const all = [
    report(1, 'personal'),
    report(2, project),
    report(3, 'project:22222222-2222-4222-8222-222222222222'),
    report(4, 'external'),
  ];
  const reached = (scope: KeptReport['scope']) =>
    reportThings(all, scope).map(({ id }) => id.at(-1));
  expect(reached('personal')).toEqual(['4', '3', '2', '1']);
  expect(reached(project)).toEqual(['4', '2']);
  // The external agent may use paid models: nothing private is in reach.
  expect(reached('external')).toEqual(['4']);
});

it('keeps a report for later questions, and deletes it with its chat', async () => {
  const database = new PrivateContentDatabase(uuid(1), {
    version: 1,
    tables: {},
  });
  const vault = {
    api: async (path: string, method: string, body?: unknown) =>
      privateContentApi(database, path, method, body),
  } as never;
  const save = (number: number, chat: number) => {
    const { id, title, task, text } = report(number, 'personal');
    keepReport(vault, { scope: 'personal', chatId: uuid(chat) })({
      ...{ id, title, task, text },
    });
  };
  save(1, 901);
  save(2, 902);
  await vi.waitFor(async () =>
    expect(await readOldChats(vault, 'personal')).toHaveLength(2),
  );
  const things = await readOldChats(vault, 'personal', uuid(901));
  expect(things.map(({ id }) => id)[0]).toBe(reportId(uuid(1)));
  // The brief of the last answer names it: it is opened at once.
  const desk = agentDesk({
    things,
    brief: {
      ...brief([]),
      now: [{ what: 'The jobs', ids: [reportId(uuid(1))] }],
    },
  });
  expect(desk.context().opened![0]!.text).toContain('Found 1');
  await privateContentApi(database, '/api/assistant/chats', 'DELETE', {
    id: uuid(901),
  });
  const left = await readOldChats(vault, 'personal');
  expect(left.map(({ id }) => id)).toEqual([reportId(uuid(2))]);
  expect(JSON.stringify(database)).not.toContain('Found 1');
});

it('lists only a few reports of earlier questions, and finds the others', () => {
  const reports = Array.from({ length: SUBAGENTS.kept }, (_, index) =>
    report(index + 1, 'personal'),
  );
  reports[0]!.text = 'The landlord is called Brandauer';
  const desk = agentDesk({ things: reportThings(reports, 'personal') });
  expect(desk.context().contents).toHaveLength(12);
  desk.open(['find:Brandauer']);
  expect(desk.context().opened![0]!.text).toContain('report:00000001#1');
});

it('lists a report once when it is stored and part of the work', () => {
  const things = reportThings([report(1, 'personal')], 'personal');
  const desk = agentDesk({ things });
  desk.lay(things.map((thing) => ({ ...thing, title: 'Of now' })));
  expect(desk.context().contents!.map(({ title }) => title)).toEqual([
    'Of now',
  ]);
});
