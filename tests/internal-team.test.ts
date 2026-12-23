// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../apps/worker/src/index';
import type { Env } from '../apps/worker/src/env';
import {
  forgetLocalModels,
  internalAccess,
} from '../apps/worker/src/teams/local';
import { InternalTeam } from '../apps/web/src/teams/internal-team';
import { runPool } from '../apps/web/src/teams/pool';
import type { AgentContext } from '../packages/domain/src/agent';
import { isLocalModel } from '../packages/domain/src/model-access';

const account = '00000000-0000-4000-8000-000000000001';
const env = (change: Partial<Env> = {}) =>
  ({
    APP_ORIGIN: 'https://app.example',
    SUPABASE_URL: 'https://auth.example',
    SUPABASE_ANON_KEY: 'public-fixture',
    SUPABASE_SERVICE_ROLE_KEY: 'service-fixture',
    ASSISTANT_API_KEY: 'secret-fixture',
    ASSISTANT_API_BASE_URL: 'https://ai.example/v1',
    ASSISTANT_CHAT_MODEL: 'alias.complex-local',
    ASSISTANT_USER_ID: account,
    ...change,
  }) as unknown as Env;
const externalNames = [
  'alias.complex-claude',
  'alias.simple-gpt',
  'azure.gpt-6.3-astra',
  'google.claude-opus-5.5',
  'google.gemini-3-pro',
  'openai/gpt-9',
  'gpt-5',
];
const body = {
  kind: 'agent',
  system: 'You are the assistant.',
  instructions: '',
  task: 'Compare three things',
  context: {
    global: { documents: '', memory: [] },
    project: { documents: '', memory: [] },
  },
  store: false,
  max_tokens: 1000,
};
/** The AI service; `reply` answers per model. Records the models asked for. */
function service(reply: (model: string) => Response) {
  const asked: string[] = [];
  vi.stubGlobal(
    'fetch',
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { pathname } = new URL(request.url);
      if (pathname === '/auth/v1/user') return Response.json({ id: account });
      if (pathname === '/v1/model/info')
        return Response.json({
          data: [
            ...externalNames.map((model_name) => ({
              model_name,
              model_info: { output_cost_per_token: 0.00001 },
            })),
            // Free by mistake is still not local.
            { model_name: 'azure.free-trial', model_info: {} },
            { model_name: 'alias.router-local', model_info: {} },
            { model_name: 'alias.medium-local', model_info: {} },
            { model_name: 'kit.other', model_info: { mode: 'chat' } },
          ],
        });
      const { model } = (await request.json()) as { model: string };
      asked.push(model);
      return reply(model);
    },
  );
  return asked;
}
const ok = (answer = 'fine') =>
  Response.json({
    choices: [
      { message: { content: JSON.stringify({ answer, proposals: [] }) } },
    ],
  });
const send = (value: unknown, runtime = env()) =>
  worker.fetch(
    new Request('https://app.example/api/teams/internal', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer owner',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(value),
    }),
    runtime,
    { waitUntil: vi.fn() },
  );
beforeEach(() => forgetLocalModels());
afterEach(() => vi.unstubAllGlobals());

describe('the internal team never reaches an external model', () => {
  it('knows external names, and treats unknown ones as external', () => {
    for (const name of externalNames) {
      expect(isLocalModel(name)).toBe(false);
      if (name !== 'gpt-5') expect(isLocalModel(name, [name])).toBe(false);
    }
    expect(isLocalModel('alias.complex-local')).toBe(true);
    expect(isLocalModel('kit.qwen3.8-flash-next')).toBe(true);
    expect(isLocalModel('my-ollama')).toBe(false);
    expect(isLocalModel('my-ollama', ['my-ollama'])).toBe(true);
  });

  it('cannot be created with an external model', () => {
    for (const model of externalNames)
      expect(() =>
        internalAccess(env({ ASSISTANT_CHAT_MODEL: model })),
      ).toThrow(/not a local one/);
    expect(() =>
      internalAccess(env({ ASSISTANT_LOCAL_MODELS: 'azure.gpt-6.3-astra' })),
    ).toThrow(/not a local one/);
    expect(Object.keys(internalAccess(env()))).toEqual(['local']);
  });

  it('refuses requests for external models, for leaders and workers', async () => {
    const asked = service(() => ok());
    for (const model of externalNames)
      expect((await send({ ...body, model })).status).toBe(400);
    expect(
      (await send(body, env({ ASSISTANT_CHAT_MODEL: 'azure.gpt-6.3-astra' })))
        .status,
    ).toBe(503);
    expect(asked).toEqual([]);
  });

  it('falls back only to local models, and gives up rather than leave them', async () => {
    let asked = service((model) =>
      model === 'alias.complex-local'
        ? Response.json({ error: { message: 'not found' } }, { status: 404 })
        : ok(),
    );
    const reply = await send(body);
    expect(await reply.json()).toEqual({ answer: 'fine', proposals: [] });
    expect(reply.headers.get('x-agent-model')).toBe('alias.medium-local');
    expect(asked).toEqual(['alias.complex-local', 'alias.medium-local']);
    // The failed model rests: the next request goes straight to the other.
    await send(body);
    expect(asked).toHaveLength(3);
    expect(asked[2]).toBe('alias.medium-local');

    forgetLocalModels();
    asked = service(() => new Response('', { status: 503 }));
    expect((await send(body)).status).toBe(503);
    expect(asked).toHaveLength(3);
    for (const model of asked) expect(isLocalModel(model)).toBe(true);
  });
});

describe('a silent local model', () => {
  afterEach(() => vi.useRealTimers());
  const stream = { stream: true };
  const signal = () => new AbortController().signal;
  /** Models named in `silent` never answer; aborts are recorded. */
  const provider = (silent: string[]) => {
    const asked: string[] = [];
    const aborted: string[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.endsWith('/model/info'))
        return Response.json({
          data: ['alias.medium-local', 'kit.other'].map((model_name) => ({
            model_name,
          })),
        });
      const { model } = JSON.parse(init.body as string) as { model: string };
      asked.push(model);
      if (!silent.includes(model)) return new Response('data: x');
      return new Promise<Response>((_, reject) =>
        init.signal!.addEventListener('abort', () => {
          aborted.push(model);
          reject(init.signal!.reason);
        }),
      );
    });
    return { asked, aborted };
  };
  it('gets a second one beside it, and is stopped when that answers', async () => {
    vi.useFakeTimers();
    const { asked, aborted } = provider(['alias.complex-local']);
    const { local } = internalAccess(env());
    const reply = local.open(stream, signal());
    await vi.advanceTimersByTimeAsync(14_000);
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_500);
    expect((await reply).model).toBe('alias.medium-local');
    expect(aborted).toEqual(['alias.complex-local']);
    // The silent one rests, so the next request does not wait for it.
    expect((await local.open(stream, signal())).model).toBe(
      'alias.medium-local',
    );
  });
  it('still wins when it begins after all, during heavy load', async () => {
    vi.useFakeTimers();
    provider(['alias.medium-local', 'kit.other']);
    const others = fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (!init.body || !(init.body as string).includes('complex-local'))
        return others(url, init);
      await new Promise((resolve) => setTimeout(resolve, 70_000));
      return new Response('data: x');
    });
    const reply = internalAccess(env()).local.open(stream, signal());
    await vi.advanceTimersByTimeAsync(71_000);
    expect((await reply).model).toBe('alias.complex-local');
  });
  it('does not keep a working model from being asked', async () => {
    vi.useFakeTimers();
    const names = ['alias.medium-local', 'kit.a', 'kit.b', 'kit.works'];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      if (url.endsWith('/model/info'))
        return Response.json({
          data: names.map((model_name) => ({ model_name })),
        });
      const { model } = JSON.parse(init.body as string) as { model: string };
      if (model === 'kit.works') return new Response('data: x');
      if (model === 'kit.a')
        return new Promise<Response>((_, reject) =>
          init.signal!.addEventListener('abort', () =>
            reject(init.signal!.reason),
          ),
        );
      return new Response('', { status: 404 });
    });
    const reply = internalAccess(env()).local.open(stream, signal());
    await vi.advanceTimersByTimeAsync(16_000);
    expect((await reply).model).toBe('kit.works');
  });
  it('is waited for when the reply does not stream', async () => {
    vi.useFakeTimers();
    const { asked } = provider(['alias.complex-local']);
    const { local } = internalAccess(env());
    void local.open({}, signal()).catch(() => {});
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toEqual(['alias.complex-local']);
  });
  it('ends in an error when all are silent, and at once when stopped', async () => {
    vi.useFakeTimers();
    const { asked, aborted } = provider([
      'alias.complex-local',
      'alias.medium-local',
      'kit.other',
    ]);
    const { local } = internalAccess(env());
    const failed = expect(local.open(stream, signal())).rejects.toMatchObject({
      status: 504,
    });
    await vi.advanceTimersByTimeAsync(181_000);
    await failed;
    expect(asked).toHaveLength(3);

    aborted.length = 0;
    const controller = new AbortController();
    const stopped = expect(
      local.open(stream, controller.signal),
    ).rejects.toThrow('stopped');
    await vi.advanceTimersByTimeAsync(16_000);
    controller.abort(new Error('stopped'));
    await stopped;
    expect(aborted).toHaveLength(2);
  });
});

const context = {
  documents: { global: 'Doc A', project: 'Doc B' },
  canSearch: true as const,
};
const memory = {
  read: async () => ({
    global: [{ kind: 'fact' as const, text: 'Local memory entry' }],
    project: [],
  }),
};
const answer = (text: string, more = {}) =>
  ({
    answer: text,
    proposals: [],
    questions: [],
    subtasks: [],
    applications: [],
    nothingNew: false,
    fields: [],
    ...more,
  }) as never;
const split = (n: number) =>
  answer('I split this.', {
    subtasks: Array.from({ length: n }, (_, i) => ({
      title: `Part ${i}`,
      instructions: `Do part ${i}`,
      ...(i === 0 && { role: 'Critic' }),
    })),
  });
type Call = { task: string; context: AgentContext };

describe('the internal team at work', () => {
  const team = (
    ask: (call: Call, signal: AbortSignal) => Promise<never>,
    workers = 3,
  ) => {
    const calls: Call[] = [];
    return {
      calls,
      team: new InternalTeam({
        memory,
        workers,
        retry: 1,
        ask: (task, context, signal) => {
          const call = { task, context };
          calls.push(call);
          return ask(call, signal);
        },
      }),
    };
  };
  const run = (it: InternalTeam, signal = new AbortController().signal) =>
    it.run({ task: 'Compare', context, signal });

  it('answers simple questions with one call, with its memory', async () => {
    const { team: it, calls } = team(async () => answer('Direct'));
    expect(await run(it)).toMatchObject({ answer: 'Direct', team: [] });
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0])).toContain('Local memory entry');
  });

  it('runs workers at the same time, with roles and memory, and merges', async () => {
    let active = 0;
    let most = 0;
    const { team: it, calls } = team(async ({ context, task }) => {
      const { team } = context;
      if (team?.role === 'worker') {
        most = Math.max(most, ++active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active--;
        return answer(`${team.as ?? 'Worker'} result of ${task}`);
      }
      return team?.results ? answer('Merged') : split(5);
    });
    const result = await run(it);
    expect(result.answer).toBe('Merged');
    expect(most).toBe(3);
    const workers = calls.filter(
      ({ context }) => context.team?.role === 'worker',
    );
    expect(workers).toHaveLength(5);
    for (const { context } of workers) {
      expect(context.global.memory).toHaveLength(1);
      expect(context.canSearch).toBeUndefined();
    }
    // The web is searched before the split or not at all.
    expect(calls[0]!.context.canSearch).toBe(true);
    expect(calls.at(-1)!.context.canSearch).toBeUndefined();
    const merge = calls.at(-1)!.context.team;
    expect(merge).toMatchObject({ role: 'leader' });
    expect(
      merge?.role === 'leader' && merge.results?.map(({ text }) => text),
    ).toEqual([
      'Critic result of Do part 0',
      ...[1, 2, 3, 4].map((i) => `Worker result of Do part ${i}`),
    ]);
  });

  it('starts a failed worker again, then goes on without it', async () => {
    const tries = new Map<string, number>();
    const { team: it, calls } = team(async ({ context, task }) => {
      if (context.team?.role !== 'worker')
        return context.team?.results ? answer('Merged') : split(3);
      tries.set(task, (tries.get(task) ?? 0) + 1);
      if (task === 'Do part 1' && tries.get(task) === 1)
        throw new Error('busy');
      if (task === 'Do part 2') throw new Error('broken');
      return answer('ok');
    });
    const { team: results } = await run(it);
    expect(results.map(({ ok }) => ok)).toEqual([true, true, false]);
    expect(tries.get('Do part 2')).toBe(2);
    expect(calls.at(-1)!.context.team).toMatchObject({ role: 'leader' });
  });

  it('never splits forever, and not at all without workers', async () => {
    const endless = team(async ({ context }) =>
      context.team?.role === 'worker' ? answer('ok') : split(2),
    );
    await run(endless.team);
    const leaders = endless.calls.filter(
      ({ context }) => context.team?.role === 'leader',
    );
    expect(leaders).toHaveLength(3);
    expect(leaders.at(-1)!.context.team).toMatchObject({ workers: 0 });

    const alone = team(async () => split(2), 0);
    expect((await run(alone.team)).answer).toBe('I split this.');
    expect(alone.calls).toHaveLength(1);
    expect(alone.calls[0]!.context.team).toBeUndefined();
  });

  it('stops everything when the user stops', async () => {
    const controller = new AbortController();
    const { team: it, calls } = team(async ({ context }, signal) => {
      if (context.team?.role !== 'worker') return split(6);
      return new Promise<never>((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    });
    const running = run(it, controller.signal);
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    controller.abort(new Error('stopped'));
    await expect(running).rejects.toThrow('stopped');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toHaveLength(4);
  });
});

describe('the worker pool', () => {
  const signal = () => new AbortController().signal;
  it('gives up a worker that hangs and ignores its abort', async () => {
    const results = await runPool({
      tasks: [1, 2, 3],
      workers: 2,
      timeout: 30,
      signal: signal(),
      run: (task) =>
        task === 1 ? new Promise<number>(() => {}) : Promise.resolve(task),
    });
    expect(results.map(({ ok }) => ok)).toEqual([false, true, true]);
    expect(results[0]).toMatchObject({ error: { name: 'TimeoutError' } });
  });
  it('keeps the order, survives a throw, and handles no tasks', async () => {
    const results = await runPool({
      tasks: [30, 5, 0],
      workers: 3,
      timeout: 1000,
      signal: signal(),
      run: (ms) => {
        if (!ms) throw new Error('at once');
        return new Promise((resolve) => setTimeout(() => resolve(ms), ms));
      },
    });
    expect(results).toMatchObject([
      { ok: true, value: 30 },
      { ok: true, value: 5 },
      { ok: false },
    ]);
    expect(
      await runPool({
        tasks: [],
        workers: 3,
        timeout: 10,
        signal: signal(),
        run: async () => 1,
      }),
    ).toEqual([]);
  });
});
