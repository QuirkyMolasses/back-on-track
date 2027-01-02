import { beforeEach, expect, it, vi } from 'vitest';
import { agentContextSchema } from '../packages/domain/src/agent';
import { stepLog } from '../packages/domain/src/agent-steps';
import { SUBAGENTS } from '../packages/domain/src/subagents';
import { agentDesk } from '../apps/web/src/agent-desk';
import {
  Unfinished,
  workInSteps,
  type LoopState,
} from '../apps/web/src/agent-loop';
import { whatThereIs } from '../apps/web/src/chat-answer';
import { translator } from '../apps/web/src/i18n';
import type { ModelChoice } from '../apps/web/src/chat-models';
import type { Helper } from '../apps/web/src/subagents';

const search = vi.hoisted(() => vi.fn());
vi.mock('../apps/web/src/web-search', async (original) => ({
  ...(await original<object>()),
  searchWithExtension: search,
}));
beforeEach(() => {
  search.mockReset();
});

type Options = Parameters<typeof workInSteps>[0];
type Found = Parameters<Options['ask']>[0];
type Helping = Parameters<Options['ask']>[1];
const empty = { documents: '' };
const run = async (
  answer: (found: Found, helper: Helping, asked: number) => object,
  change: Partial<Options> = {},
) => {
  const main: Found[] = [];
  const shown: Helper[][] = [];
  const steps = stepLog();
  const outcome = await workInSteps({
    ...{ extensions: ['extension'], pages: [], typed: ['Compare the cells'] },
    ...{ fallback: 'Compare', desk: agentDesk({ things: [] }), steps },
    signal: new AbortController().signal,
    read: async () => ({ pages: [], failed: [] }),
    helpers: (helpers) => shown.push(helpers),
    ask: async (found, helper) => {
      agentContextSchema.parse({ global: empty, project: empty, ...found });
      if (!helper) main.push(found);
      return (await answer(found, helper, main.length)) as never;
    },
    ...change,
  });
  return { main, shown, outcome, steps: steps.list() };
};
const tasks = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    title: `Part ${index + 1}`,
    task: `Do part ${index + 1}`,
  }));
const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

it('lets subagents work at the same time and goes on with their reports', async () => {
  let working = 0;
  let most = 0;
  const count = SUBAGENTS.atOnce + 5;
  const { main, shown, outcome, steps } = await run(
    async (found, helper, asked) => {
      if (!helper)
        return asked === 1
          ? { answer: '…', subagents: tasks(count) }
          : { answer: 'All compared.' };
      // It cannot send out others.
      expect(found.canDelegate).toBeUndefined();
      expect(found.subagents).toBeUndefined();
      most = Math.max(most, ++working);
      await pause();
      working--;
      return { answer: `Report on ${/Do (part .*)/.exec(helper.task)![1]}` };
    },
  );
  expect(outcome.result.answer).toBe('All compared.');
  expect(most).toBe(SUBAGENTS.atOnce);
  expect(main).toHaveLength(2);
  expect(main[0]!.canDelegate).toBe(true);
  expect(main[1]!.subagents).toHaveLength(count);
  expect(main[1]!.subagents![2]).toMatchObject({
    ...{ title: 'Part 3', text: 'Report on part 3' },
    run: { ended: 'done' },
  });
  // The user sees how many are at work, and that they are done.
  const states = shown.map((helpers) => ({
    working: helpers.filter(({ state }) => state === 'working').length,
    waiting: helpers.filter(({ state }) => state === 'waiting').length,
  }));
  expect(states).toContainEqual({ working: SUBAGENTS.atOnce, waiting: 5 });
  expect(shown.at(-1)).toEqual([]);
  expect(steps.map(({ kind }) => kind)).toContain('subagents');
});

it('searches as a subagent only with words of the user and hands on its pages', async () => {
  const page = { title: 'Cells', url: 'https://cells.example.org/', text: 'x' };
  search.mockResolvedValue([page]);
  const { main, outcome } = await run((found, helper, asked) => {
    if (helper)
      return found.web
        ? { answer: 'Found.' }
        : { answer: '…', search: ['cells private-word'] };
    return asked === 1
      ? { answer: '…', subagents: tasks(1) }
      : { answer: 'Done.' };
  });
  expect(search.mock.calls[0]![1]).toBe('cells');
  expect(outcome.web).toMatchObject([page]);
  // The agent can open the page itself to check it.
  expect(main[1]!.addresses).toEqual([{ text: 'Cells', url: page.url }]);
  expect(main[1]!.web).toBeUndefined();
});

it('searches while the subagents of the same reply work', async () => {
  const page = { title: 'Cells', url: 'https://cells.example.org/', text: 'x' };
  // Neither ends before the other has begun.
  let searching = () => {};
  const searched = new Promise<void>((resolve) => (searching = resolve));
  let helping = () => {};
  const helped = new Promise<void>((resolve) => (helping = resolve));
  search.mockImplementation(async () => {
    searching();
    await helped;
    return [page];
  });
  const { main } = await run(async (_, helper, asked) => {
    if (helper) {
      helping();
      await searched;
      return { answer: 'Report' };
    }
    return asked === 1
      ? { answer: '…', search: ['cells'], subagents: tasks(2) }
      : { answer: 'Done.' };
  });
  expect(main).toHaveLength(2);
  expect(main[1]!.web).toMatchObject([page]);
  expect(main[1]!.subagents).toHaveLength(2);
});

it('searches again after an interruption what had brought nothing yet', async () => {
  let kept: LoopState | undefined;
  const controller = new AbortController();
  search.mockImplementation(async () => {
    // A report arrives and is saved while the search is still running.
    await pause();
    await pause();
    controller.abort(new Error('Closed'));
    throw new Error('Closed');
  });
  await run(
    (_, helper) =>
      helper
        ? { answer: 'Report' }
        : { answer: '…', search: ['cells'], subagents: tasks(1) },
    {
      signal: controller.signal,
      save: (state) => (kept = structuredClone(state)),
    },
  ).catch(() => {});
  expect(kept!.sent![0]!.report).toBe('Report');
  expect(kept!.searched).toEqual([]);
});

it('goes on when a subagent fails, and never sends the same task twice', async () => {
  let sent = 0;
  const { main } = await run(
    (_, helper, asked) => {
      if (!helper)
        return asked <= 2
          ? { answer: '…', subagents: tasks(2) }
          : { answer: 'Done.' };
      if (helper.task.endsWith('part 1')) throw new Error('No luck');
      sent++;
      return { answer: 'Fine' };
    },
    { pause: async () => {} },
  );
  expect(sent).toBe(1);
  expect(main[1]!.subagents![0]!.text).toContain('No luck');
  expect(main[1]!.subagents![1]!.text).toBe('Fine');
  expect(main[2]!.canDelegate).toBeUndefined();
});

it('keeps finished reports over an interruption', async () => {
  let kept: LoopState | undefined;
  const controller = new AbortController();
  await run(
    async (_, helper) => {
      if (!helper) return { answer: '…', subagents: tasks(2) };
      if (helper.task.endsWith('part 1')) return { answer: 'First' };
      await pause();
      controller.abort(new Error('Closed'));
      throw new Error('Closed');
    },
    {
      signal: controller.signal,
      save: (state) => (kept = structuredClone(state)),
    },
  ).catch(() => {});
  const again: string[] = [];
  const { main } = await run(
    (_, helper) => {
      if (helper) again.push(helper.task);
      return { answer: helper ? 'Second' : 'Done.' };
    },
    { resume: kept },
  );
  expect(again).toHaveLength(1);
  expect(again[0]).toContain('Do part 2');
  expect(main[0]!.subagents!.map(({ text }) => text)).toEqual([
    'First',
    'Second',
  ]);
});

it('ends with the subagents when the user stops work without an end', async () => {
  let end = () => {};
  const ended = new Promise<void>((resolve) => (end = resolve));
  let stopped = false;
  const { outcome, shown } = await run(
    (_, helper) => {
      if (!helper) return { answer: 'So far', subagents: tasks(1) };
      return new Promise<object>((_resolve, reject) => {
        helper.signal.addEventListener('abort', () => {
          stopped = true;
          reject(new Error('Stopped'));
        });
        end();
      });
    },
    { ended, asked: 'Go on until I stop you' },
  );
  expect(outcome.result.answer).toBe('So far');
  expect(stopped).toBe(true);
  expect(shown.at(-1)).toEqual([]);
});

it('goes on with the model it changed to, but does not change forever', async () => {
  let current = 'a';
  const models = {
    now: () => current,
    context: () => ({
      current,
      available: ['a', 'b'].map((id) => ({ id, by: 'KIT' })),
    }),
    change: (id: string) => id !== current && ((current = id), true),
    ...{ failed: () => false, effort: () => undefined, sees: () => false },
  } as unknown as ModelChoice;
  const { main, steps } = await run(
    (found) => ({
      answer: 'Hm',
      model: found.models?.current === 'a' ? 'b' : 'a',
    }),
    { models },
  );
  expect(main[1]!.models!.current).toBe('b');
  expect(main).toHaveLength(4);
  expect(main.at(-1)!.models).toBeUndefined();
  expect(steps.filter(({ kind }) => kind === 'model')).toHaveLength(3);
});

/** Works until it is stopped, after one search. */
const endlessly = (found: Found, helper: Helping) =>
  found.web
    ? new Promise<object>((_, reject) =>
        helper!.signal.addEventListener('abort', () =>
          reject(new Error('Aborted')),
        ),
      )
    : { answer: 'Looking for cells.', search: ['cells'] };

it('lets the agent look into a subagent, stop it and divide its task', async () => {
  vi.useFakeTimers();
  try {
    const page = {
      ...{ title: 'Cells', url: 'https://cells.example.org/', text: 'x' },
    };
    search.mockResolvedValue([page]);
    const work = run((found, helper, asked) => {
      if (helper)
        return helper.task.includes('Do part 1')
          ? endlessly(found, helper)
          : { answer: 'Report' };
      if (asked === 1)
        return { answer: '…', subagents: tasks(2), checkAfter: 2 };
      if (asked === 2) return { answer: 'Let me see.', open: ['subagent:1'] };
      if (asked === 3)
        return {
          answer: 'Too large.',
          stopSubagents: ['subagent:1'],
          subagents: [{ title: 'Half', task: 'Do half' }],
        };
      return { answer: 'Done.' };
    });
    await vi.advanceTimersByTimeAsync(119_000);
    await vi.advanceTimersByTimeAsync(5_000);
    const { main, outcome, shown, steps } = await work;
    // The one that is done has reported; the other is still at work.
    expect(main[1]!.subagents).toHaveLength(1);
    expect(main[1]!.crew).toMatchObject([
      { id: 'subagent:1', title: 'Part 1', state: 'working', minutes: 2 },
    ]);
    expect(main[1]!.crew![0]!.steps!.join()).toContain('search: cells');
    const inside = main[2]!.opened!.find(({ id }) => id === 'subagent:1#1')!;
    expect(inside.text).toContain('Do part 1');
    expect(inside.text).toContain('https://cells.example.org/');
    // What it had found is not lost, and the smaller task was done.
    expect(main).toHaveLength(4);
    expect(main[3]!.crew).toBeUndefined();
    const reports = main[3]!.subagents!;
    expect(reports.map(({ title }) => title)).toEqual([
      ...['Part 1', 'Part 2', 'Half'],
    ]);
    expect(reports[0]!.text).toMatch(/^You stopped this subagent.*Cells/s);
    expect(outcome.web).toMatchObject([page]);
    expect(shown.flat().map(({ state }) => state)).toContain('stopped');
    expect(steps).toContainEqual({ kind: 'stopped', text: 'Part 1' });
  } finally {
    vi.useRealTimers();
  }
});

it('does not end while subagents work, and starts none that is stopped', async () => {
  vi.useFakeTimers();
  try {
    const begun = new Set<string>();
    search.mockResolvedValue([
      { title: 'Cells', url: 'https://cells.example.org/', text: 'x' },
    ]);
    const count = SUBAGENTS.atOnce + 3;
    const work = run((found, helper, asked) => {
      if (helper) {
        begun.add(helper.task);
        return endlessly(found, helper);
      }
      if (asked === 1) return { answer: '…', subagents: tasks(count) };
      // It answers although they are still at work: that is no end.
      if (asked === 2) return { answer: 'Too early.' };
      if (asked === 3) return { answer: 'Enough.', stopSubagents: ['all'] };
      return { answer: 'Final.' };
    });
    await vi.advanceTimersByTimeAsync(2 * SUBAGENTS.check * 60_000 + 10);
    await vi.advanceTimersByTimeAsync(2 * SUBAGENTS.check * 60_000 + 10);
    const { main, outcome } = await work;
    expect(main[1]!.crew).toHaveLength(count);
    expect(outcome.result.answer).toBe('Final.');
    expect(main[3]!.subagents).toHaveLength(count);
    expect(begun.size).toBe(SUBAGENTS.atOnce);
  } finally {
    vi.useRealTimers();
  }
});

it('hears at once what the user writes while subagents work', async () => {
  search.mockResolvedValue([
    { title: 'Cells', url: 'https://cells.example.org/', text: 'x' },
  ]);
  const said: string[] = [];
  const { main } = await run(
    (found, helper, asked) => {
      if (helper) {
        said[0] = 'Stop them';
        return endlessly(found, helper);
      }
      if (asked === 1) return { answer: '…', subagents: tasks(1) };
      return found.crew
        ? { answer: '…', stopSubagents: ['all'] }
        : { answer: 'Done.' };
    },
    { additions: { take: () => [...said], close: () => true } },
  );
  expect(main[1]!.added).toEqual(['Stop them']);
  expect(main[1]!.crew).toHaveLength(1);
});

it('tells why a reply was lost, and hands over what there is when it gives up', async () => {
  let kept: LoopState | undefined;
  const page = { title: 'Cells', url: 'https://cells.example.org/', text: 'x' };
  search.mockResolvedValue([page]);
  const options = {
    pause: async () => {},
    save: (state: LoopState) => (kept = structuredClone(state)),
  };
  const error = await run((_, _helper, asked) => {
    if (asked === 1)
      return {
        ...{ answer: 'Looking.', search: ['cells'] },
        brief: {
          ...{ goal: 'Cells', known: ['Two venues'], next: ['The third'] },
          ...{ now: [], later: [], questions: [] },
        },
      };
    throw new Error('The reply broke off.');
  }, options).catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(Unfinished);
  const broken = error as Unfinished;
  expect(broken.message).toBe('The reply broke off.');
  expect(broken.outcome.web).toMatchObject([page]);
  const text = whatThereIs(broken, translator('en'));
  expect(text).toContain('broke off (The reply broke off)');
  expect(text).toContain('- Two venues');
  expect(text).toContain('- The third');
  // Asked again, it knows why and looks nothing up a second time.
  const { main } = await run(() => ({ answer: 'Done.' }), { resume: kept });
  expect(main[0]!.lastFailure).toBe('The reply broke off.');
  expect(main[0]!.web).toMatchObject([page]);
  expect(search).toHaveBeenCalledTimes(1);
});
