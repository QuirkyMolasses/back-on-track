// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../apps/worker/src/index';
import type { Env } from '../apps/worker/src/env';
import {
  forgetLocalModels,
  internalAccess,
} from '../apps/worker/src/teams/local';
import { leaderAccess, workerAccess } from '../apps/worker/src/teams/external';
import {
  ExternalError,
  ExternalModels,
  LocalModel,
  type SendStep,
} from '../apps/web/src/teams/external-client';
import {
  ExternalTeam,
  type TeamLive,
} from '../apps/web/src/teams/external-team';
import { InternalTeam } from '../apps/web/src/teams/internal-team';
import { createWebTool } from '../apps/web/src/teams/web-tool';
import { WebSearchProblem } from '../apps/web/src/web-search';
import type {
  ExternalChat,
  TeamStep,
} from '../packages/domain/src/external-agent';

const t = ((key: string) => key) as never;
const question = 'Compare battery types';
const chat = (): ExternalChat => ({
  id: crypto.randomUUID(),
  title: 'Batteries',
  created_at: '2026-12-23T10:00:00.000Z',
  updated_at: '2026-12-23T10:00:00.000Z',
  turns: [
    {
      question,
      answer: '',
      at: '2026-12-23T10:00:00.000Z',
      done: false,
      cost: 0,
      models: [],
      log: [],
    },
  ],
  notes: ['Known note'],
  document: { title: '', sections: [] },
  sources: [],
});
const paid = { id: 'alias.complex-claude', input: 4, output: 20 };
type Reply = string | Error | Promise<string>;
const delegate = (n: number, more = '') =>
  Array.from(
    { length: n },
    (_, i) =>
      `<delegate title="Part ${i}" role="Role ${i}">Do part ${i}</delegate>`,
  ).join('') + more;
const part = (step: TeamStep) => /Do part (\d+)/.exec(step.prompt)?.[1];

function setup(
  answer: (step: TeamStep, signal: AbortSignal) => Reply,
  options: {
    workers?: number;
    paid?: boolean;
    maxCost?: number;
    maxRequests?: number;
    timeout?: number;
    search?: never;
  } = {},
) {
  const steps: TeamStep[] = [];
  const send: SendStep = async (step, signal) => {
    steps.push(step);
    const text = await answer(step, signal);
    if (text instanceof Error) throw text;
    return { text, usage: null, cut: false };
  };
  const live: TeamLive[] = [];
  const chats: ExternalChat[] = [];
  const controller = new AbortController();
  const external = new ExternalModels({
    send,
    models: [paid],
    maxCost: options.maxCost ?? 100,
    maxRequests: options.maxRequests ?? 20,
  });
  const team = new ExternalTeam({
    local: new LocalModel(send, 1),
    external: options.paid === false ? null : external,
    web: createWebTool({
      ids: ['extension'],
      t,
      signal: controller.signal,
      search: async (_, query) => [
        { title: query, url: 'https://example.org/a', text: 'Text' },
      ],
    }),
    workers: options.workers ?? 3,
    instructions: 'Preprompt',
    status: null,
    t,
    timeout: options.timeout,
  });
  return {
    steps,
    live,
    chats,
    controller,
    external,
    run: () =>
      team.run({
        chat: chat(),
        today: '2026-12-23',
        signal: controller.signal,
        onChat: (next) => chats.push(next),
        onLive: (next) => live.push(next),
      }),
  };
}
const models = (steps: TeamStep[]) =>
  steps
    .filter((step) => step.role === 'leader')
    .map((step) => step.model ?? 'local');

describe('the external team at work', () => {
  it('plans and judges with the paid model, and works in parallel locally', async () => {
    let active = 0;
    let most = 0;
    let round = 0;
    const { run, steps, live } = setup(async (step) => {
      if (step.role === 'worker') {
        most = Math.max(most, ++active);
        // Later parts end first; the order must not depend on it.
        await new Promise((resolve) =>
          setTimeout(resolve, 40 - 8 * Number(part(step))),
        );
        active--;
        return `<note>Note ${part(step)}</note><section title="S${part(step)}">Text ${part(step)}</section>Report ${part(step)}<done/>`;
      }
      return [
        delegate(4, '<done/>'),
        'I polish.<note>checked</note>',
        'Final decision<done/>',
      ][round++]!;
    });
    const done = await run();
    expect(models(steps)).toEqual([paid.id, paid.id, 'local']);
    expect(most).toBe(3);
    const workers = steps.filter(({ role }) => role === 'worker');
    expect(workers).toHaveLength(4);
    expect(workers[0]!.system).toContain('Role 0');
    expect(workers[0]!.system).not.toContain('<delegate');
    expect(workers[0]!.prompt).toContain(question);
    expect(done.turns.at(-1)).toMatchObject({
      answer: 'Final decision',
      done: true,
    });
    expect(done.document.sections.map(({ title }) => title)).toEqual([
      'S0',
      'S1',
      'S2',
      'S3',
    ]);
    expect(done.notes).toEqual([
      'Known note',
      'Note 0',
      'Note 1',
      'Note 2',
      'Note 3',
      'checked',
    ]);
    const judged = steps.filter(({ role }) => role === 'leader')[1]!.prompt;
    expect(judged).toContain('Report 3');
    expect(live.at(-1)).toBeDefined();
    expect(
      live.some(({ team }) => team.length === 4 && team[3]!.state === 'done'),
    ).toBe(true);
  });

  it('keeps both sections when two workers use the same title', async () => {
    let round = 0;
    const { run } = setup((step) =>
      step.role === 'worker'
        ? `<section title="Same">Text ${part(step)}</section>ok<done/>`
        : round++
          ? 'End<done/>'
          : delegate(2),
    );
    expect((await run()).document.sections).toEqual([
      { title: 'Same', markdown: 'Text 0' },
      { title: 'Same (Part 1)', markdown: 'Text 1' },
    ]);
  });

  it('goes on without a worker that hangs or fails and keeps its work', async () => {
    let round = 0;
    let first = true;
    const { run, steps, chats } = setup(
      (step) => {
        if (step.role === 'leader') return round++ ? 'End<done/>' : delegate(3);
        if (part(step) === '0') {
          // Finds something, then never answers again, deaf to its abort.
          if (!first) return new Promise<string>(() => {});
          first = false;
          return '<note>Half a finding</note>';
        }
        return part(step) === '1'
          ? new ExternalError('No', 400)
          : 'Report 2<done/>';
      },
      { timeout: 60 },
    );
    const done = await run();
    expect(done.turns.at(-1)).toMatchObject({ answer: 'End', done: true });
    expect(done.notes).toContain('Half a finding');
    const judged = steps.filter(({ role }) => role === 'leader')[1]!.prompt;
    expect(judged).toMatch(/Worker "Part 0" failed \(The agent took too long/);
    expect(judged).toContain('Worker "Part 1" failed (No)');
    expect(judged).toContain('Report 2');
    // Saved while the others were still working.
    expect(chats[0]!.notes).toContain('Half a finding');
  });

  it('asks the last worker to finish once the others are done', async () => {
    let round = 0;
    const { run, steps } = setup((step) =>
      step.role === 'leader'
        ? round++
          ? 'End<done/>'
          : delegate(3)
        : part(step) === '0'
          ? '<note>one more thing</note>'
          : 'Report<done/>',
    );
    await run();
    const slow = steps.filter(
      (step) => step.role === 'worker' && part(step) === '0',
    );
    expect(slow).toHaveLength(4);
    expect(slow.at(-1)!.prompt).toContain('Finish now');
    expect(steps.filter(({ role }) => role === 'leader')[1]!.prompt).toContain(
      'Worker "Part 0" ran out of steps',
    );
  });

  it('stops all workers at once when the user stops', async () => {
    const { run, steps, controller } = setup((step, signal) => {
      if (step.role === 'leader') return delegate(6);
      return new Promise<string>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason)),
      );
    });
    const running = run();
    await vi.waitFor(() => expect(steps).toHaveLength(4));
    controller.abort(new Error('stopped'));
    await expect(running).rejects.toThrow('stopped');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(steps).toHaveLength(4);
  });

  it('tells an agent when its searches find nothing new', async () => {
    let round = 0;
    const { run, steps } = setup(() =>
      round++ < 2 ? `<search>query ${round}</search>` : 'End<done/>',
    );
    await run();
    expect(steps[1]!.prompt).not.toContain('only pages you already had');
    expect(steps[2]!.prompt).toContain('only pages you already had');
  });

  it('ends the searches of a worker that goes in circles', async () => {
    let round = 0;
    let query = 0;
    const { run, steps } = setup((step) =>
      step.role === 'leader'
        ? round++
          ? 'End<done/>'
          : delegate(1)
        : `<search>query ${query++}</search>`,
    );
    const done = await run();
    const last = steps.filter(({ role }) => role === 'worker').at(-1)!;
    expect(last.prompt).toContain('Searching has ended');
    // One that found something and two that did not.
    expect(
      done.turns[0]!.log.filter((line) => line.includes('externalLogSearch')),
    ).toHaveLength(3);
  });

  it('ends the searches of a leader that goes in circles too', async () => {
    let query = 0;
    const { run } = setup(() =>
      query < 6 ? `<search>query ${query++}</search>` : 'End<done/>',
    );
    expect(
      (await run()).turns[0]!.log.filter((line) =>
        line.includes('externalLogSearch'),
      ),
    ).toHaveLength(3);
  });

  it('does not take an announcement for the final answer', async () => {
    const texts = ['I will start now.', '<note>Real work</note>', 'End<done/>'];
    const working = setup(() => texts.shift()!);
    expect(await working.run()).toMatchObject({
      notes: ['Known note', 'Real work'],
      turns: [{ answer: 'End', done: true }],
    });
    // A real answer without the tag is confirmed once and kept.
    const answers = ['Paris.', '<done/>'];
    const simple = setup(() => answers.shift()!);
    expect((await simple.run()).turns[0]).toMatchObject({
      answer: 'Paris.',
      done: true,
    });
  });

  it('works alone without workers', async () => {
    let round = 0;
    const { run, steps } = setup(() => (round++ ? 'End<done/>' : delegate(2)), {
      workers: 0,
    });
    await run();
    expect(steps.every(({ role }) => role === 'leader')).toBe(true);
    expect(steps[0]!.system).not.toContain('<delegate');
    expect(steps[1]!.prompt).toContain('There are no workers');
  });
});

describe('the fallback to the local model', () => {
  const flow = (external: () => Reply) => {
    let round = 0;
    return (step: TeamStep): Reply => {
      if (step.role === 'leader' && step.model) return external();
      if (step.role === 'worker') return 'Report<done/>';
      return round++ ? 'End<done/>' : delegate(2);
    };
  };
  it.each([
    ['no key', 401, 1],
    ['no credit', 402, 1],
    ['switched off', 403, 1],
    ['rate limit', 429, 2],
    ['outage', 503, 2],
    ['time limit', 504, 2],
  ])('finishes the task locally: %s', async (_, status, calls) => {
    const { run, steps, external } = setup(
      flow(() => new ExternalError('External problem', status)),
    );
    const done = await run();
    expect(done.turns.at(-1)).toMatchObject({ answer: 'End', done: true });
    expect(done.turns.at(-1)!.log.join()).toContain('External problem');
    expect(external.requests).toBe(calls);
    expect(external.usable()).toEqual([]);
    expect(steps.filter(({ role }) => role === 'worker')).toHaveLength(2);
  });
  it('does the same after a network error, and without any external client', async () => {
    const broken = setup(flow(() => new TypeError('network')));
    expect((await broken.run()).turns.at(-1)!.done).toBe(true);
    const local = setup(
      flow(() => 'never'),
      { paid: false },
    );
    expect((await local.run()).turns.at(-1)!.done).toBe(true);
    expect(models(local.steps)).toEqual(['local', 'local']);
  });
  it('gives up a paid model that hangs, for good after the second time', async () => {
    const send = vi.fn<SendStep>(() => new Promise(() => {}));
    const external = new ExternalModels({
      send,
      models: [paid],
      maxCost: 100,
      maxRequests: 9,
      timeout: 5,
    });
    const { signal } = new AbortController();
    for (let i = 0; i < 2; i++)
      await expect(external.ask(paid.id, 's', 'p', signal)).rejects.toThrow(
        'too long',
      );
    expect(external.usable()).toEqual([]);
  });
  it('does not pay twice for an empty reply', async () => {
    const { run, steps } = setup(flow(() => ''));
    expect((await run()).turns.at(-1)!.done).toBe(true);
    // Once for the plan, once for judging; the local model answers instead.
    expect(models(steps)).toEqual([paid.id, 'local', paid.id, 'local']);
  });
  it('stops calling external models once the budget is used up', async () => {
    let round = 0;
    const { run, steps, external } = setup(
      (step) =>
        step.role === 'worker'
          ? 'Report<done/>'
          : ++round > 5
            ? 'End<done/>'
            : delegate(1),
      { maxRequests: 2 },
    );
    await run();
    expect(external.requests).toBe(2);
    expect(models(steps)).toEqual([
      paid.id,
      paid.id,
      'local',
      'local',
      'local',
      'local',
    ]);
  });
  it('reserves the highest cost first, so parallel calls cannot overshoot', async () => {
    const send = vi.fn<SendStep>(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return {
        text: 'x',
        cut: false,
        usage: { input: 0, output: 0, cost: 0.1 },
      };
    });
    // One step can cost about $0.24.
    const external = new ExternalModels({
      send,
      models: [paid],
      maxCost: 0.5,
      maxRequests: 9,
    });
    const signal = new AbortController().signal;
    const calls = await Promise.allSettled(
      Array.from({ length: 5 }, () => external.ask(paid.id, 's', 'p', signal)),
    );
    expect(send).toHaveBeenCalledTimes(2);
    expect(calls.filter(({ status }) => status === 'rejected')).toHaveLength(3);
    expect(external.left).toBeCloseTo(0.3);
  });
  it('tries the local model again when the service is busy', async () => {
    let calls = 0;
    const local = new LocalModel(async () => {
      if (++calls < 3) throw new ExternalError('busy', 429);
      return { text: 'ok', usage: null, cut: false };
    }, 1);
    const signal = new AbortController().signal;
    expect((await local.ask('worker', 's', 'p', signal)).text).toBe('ok');
    expect(calls).toBe(3);
  });
});

describe('the external team cannot reach local memory', () => {
  const access = () => ({
    local: new LocalModel(async () => ({ text: '', usage: null, cut: false })),
    external: null,
    web: createWebTool({ ids: [], t, signal: new AbortController().signal }),
    workers: 1,
    instructions: 'x',
    status: null,
    t,
  });
  it('refuses a memory handle, a vault, or an external model for workers', () => {
    expect(() => new ExternalTeam(access())).not.toThrow();
    for (const extra of ['memory', 'vault', 'key', 'store'])
      expect(
        () => new ExternalTeam({ ...access(), [extra]: {} } as never),
      ).toThrow(`must not be given: ${extra}`);
    expect(
      () =>
        new ExternalTeam({
          ...access(),
          local: new ExternalModels({
            send: vi.fn(),
            models: [],
            maxCost: 1,
            maxRequests: 1,
          }),
        } as never),
    ).toThrow('need the local model');
    expect(
      () =>
        new InternalTeam({
          ask: vi.fn(),
          memory: { read: vi.fn() },
          workers: 1,
          external: {},
        } as never),
    ).toThrow('must not be given: external');
  });

  /** Every module a file loads at run time, followed to the end. */
  const loads = (entry: string, seen = new Set<string>()) => {
    if (seen.has(entry)) return seen;
    seen.add(entry);
    const source = readFileSync(entry, 'utf8').replace(
      /\bimport type [^;]+;/g,
      '',
    );
    for (const [, path] of source.matchAll(
      /(?:from|import)\s*\(?\s*'(\.[^']+)'/g,
    )) {
      const base = resolve(dirname(entry), path!);
      const file = [base, `${base}.ts`, `${base}.tsx`].find((name) => {
        try {
          return !!readFileSync(name);
        } catch {
          return false;
        }
      });
      if (file) loads(file, seen);
    }
    return seen;
  };
  const web = (name: string) => resolve('apps/web/src', name);
  it('loads no code that can open memory, documents or the vault', () => {
    for (const entry of ['external-team', 'external-client', 'web-tool']) {
      const files = [...loads(web(`teams/${entry}.ts`))];
      expect(files.length).toBeGreaterThan(5);
      for (const store of [
        'agent-memory',
        'assistant-store',
        'assistant-api',
        'course-context',
        'private-content',
        'private-vault-controller',
        'teams/internal-team',
      ])
        expect(files.filter((file) => file.includes(`/${store}`))).toEqual([]);
    }
  });
  it('and the internal team loads no code that can call external models', () => {
    const files = [
      ...loads(web('teams/internal-team.ts')),
      ...loads(resolve('apps/worker/src/teams/local.ts')),
    ];
    expect(files.filter((file) => /\/external/.test(file))).toEqual([]);
  });
});

describe('the server of the external team', () => {
  const account = '00000000-0000-4000-8000-000000000001';
  const env = (change: Partial<Env> = {}) =>
    ({
      APP_ORIGIN: 'https://app.example',
      SUPABASE_URL: 'https://auth.example',
      SUPABASE_ANON_KEY: 'public-fixture',
      SUPABASE_SERVICE_ROLE_KEY: 'service-fixture',
      ASSISTANT_API_KEY: 'secret-fixture',
      ASSISTANT_API_BASE_URL: 'https://team.example/v1',
      ASSISTANT_CHAT_MODEL: 'alias.complex-local',
      ASSISTANT_USER_ID: account,
      ...change,
    }) as unknown as Env;
  const asked: string[] = [];
  beforeEach(() => {
    forgetLocalModels();
    asked.length = 0;
    vi.stubGlobal(
      'fetch',
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const { pathname } = new URL(request.url);
        if (pathname === '/auth/v1/user') return Response.json({ id: account });
        if (pathname === '/v1/model/info')
          return Response.json({
            data: [
              {
                model_name: paid.id,
                model_info: {
                  input_cost_per_token: 0.000004,
                  output_cost_per_token: 0.00002,
                },
              },
            ],
          });
        if (pathname === '/key/info') return new Response('', { status: 500 });
        asked.push(((await request.json()) as { model: string }).model);
        return new Response('data: [DONE]\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        });
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());
  const send = (body: unknown, runtime = env()) =>
    worker.fetch(
      new Request('https://app.example/api/teams/external', {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer owner',
          'Content-Type': 'application/json',
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      runtime,
      { waitUntil: vi.fn() },
    );
  const step = { system: 's', prompt: 'p', store: false };

  it('gives workers no external client, and refuses a model from them', async () => {
    expect(Object.keys(workerAccess(env()))).toEqual(['local']);
    expect(Object.keys(internalAccess(env()))).toEqual(['local']);
    expect(
      (await send({ ...step, role: 'worker', model: paid.id })).status,
    ).toBe(400);
    expect((await send({ ...step, role: 'worker' })).status).toBe(200);
    expect(asked).toEqual(['alias.complex-local']);
    expect(
      (await send({ ...step, role: 'leader', model: paid.id })).status,
    ).toBe(200);
    expect(asked[1]).toBe(paid.id);
  });
  it('has no external model at all once it is switched off', async () => {
    const off = env({ ASSISTANT_EXTERNAL: 'off' });
    expect(leaderAccess(off).external).toBeNull();
    expect(
      (await send({ ...step, role: 'leader', model: paid.id }, off)).status,
    ).toBe(403);
    expect(asked).toEqual([]);
    expect(await (await send(null, off)).json()).toMatchObject({
      models: [],
      credit: null,
    });
    expect((await send({ ...step, role: 'leader' }, off)).status).toBe(200);
    expect(asked).toEqual(['alias.complex-local']);
  });
});

describe('the web tool of a team', () => {
  it('loads a page once for all workers and opens only seen addresses', async () => {
    const signal = new AbortController().signal;
    const read = vi.fn(async (_: string[], urls: string[]) => ({
      pages: urls.map((url) => ({
        title: 'Page',
        url,
        text: 'See https://example.org/next',
      })),
      failed: [],
    }));
    const web = createWebTool({ ids: ['x'], t, signal, read });
    web.allow('Use https://example.org/start please');
    const [one, two] = await Promise.all([
      web.run([], ['https://example.org/start'], signal),
      web.run(
        [],
        ['https://example.org/start', 'https://evil.example/x'],
        signal,
      ),
    ]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(one.results[0]).toContain('Page');
    expect(two.results[0]).toContain('https://evil.example/x was not opened');
    await web.run([], ['https://example.org/next'], signal);
    expect(read).toHaveBeenCalledTimes(2);
  });
  it('gives up the web for good when it is not allowed, and retries failures', async () => {
    const signal = new AbortController().signal;
    let error = new WebSearchProblem('failed', 'slow');
    const search = vi.fn(async () => Promise.reject(error));
    const web = createWebTool({ ids: ['x'], t, signal, search });
    expect((await web.run(['a'], [], signal)).results[0]).toContain('slow');
    await web.run(['a'], [], signal);
    expect(search).toHaveBeenCalledTimes(2);
    expect(web.available).toBe(true);
    error = new WebSearchProblem('permission');
    await web.run(['b'], [], signal);
    expect(web.available).toBe(false);
    await web.run(['c'], [], signal);
    expect(search).toHaveBeenCalledTimes(3);
  });
});
