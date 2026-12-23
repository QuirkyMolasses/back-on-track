// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import {
  ExternalError,
  ExternalModels,
  LocalModel,
  type SendStep,
} from '../apps/web/src/teams/external-client';
import { ExternalTeam } from '../apps/web/src/teams/external-team';
import { InternalTeam } from '../apps/web/src/teams/internal-team';
import { createWebTool } from '../apps/web/src/teams/web-tool';
import {
  externalChatSchema,
  type ExternalChat,
} from '../packages/domain/src/external-agent';

/** The same "random" numbers for the same seed, so a failure can be repeated. */
function random(seed: number) {
  return () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return seed / 4_294_967_296;
  };
}
const t = ((key: string) => key) as never;
const now = '2026-12-23T10:00:00.000Z';
const chat = (): ExternalChat => ({
  id: crypto.randomUUID(),
  title: 'Stress',
  created_at: now,
  updated_at: now,
  turns: [
    {
      question: 'Goal',
      answer: '',
      at: now,
      done: false,
      cost: 0,
      models: [],
      log: [],
    },
  ],
  notes: [],
  document: { title: '', sections: [] },
  sources: [],
});
const never = () => new Promise<never>(() => {});

it('the external team always ends, within its limits, whatever the models do', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const runs = Array.from({ length: 60 }, async (_, seed) => {
    const next = random(seed + 1);
    const workers = seed % 9;
    let active = 0;
    let most = 0;
    let cost = 0;
    const send: SendStep = async (step, signal, onText) => {
      const external = step.role === 'leader' && !!step.model;
      // A paid model for a worker would be a leak.
      expect(step.role === 'worker' && 'model' in step).toBe(false);
      if (step.role === 'worker') most = Math.max(most, ++active);
      try {
        await new Promise((resolve) => setTimeout(resolve, next() * 4));
        signal.throwIfAborted();
        const dice = next();
        if (dice < 0.05) return await never();
        if (dice < 0.2)
          throw new ExternalError(
            'x',
            [401, 402, 429, 500, 503, 504][Math.floor(next() * 6)]!,
          );
        if (dice < 0.23) throw new TypeError('network');
        const text = [
          '',
          '<search>a</search><note>n</note>',
          `<section title="S${Math.floor(next() * 3)}">text</section>`,
          '<read>https://example.org/unknown</read><open title="S1"/>',
          '<delegate title="A" role="Critic">do a</delegate><delegate title="B">do b</delegate><delegate title="A">again</delegate>',
          '<append title="S1">half',
          '<model id="paid"/>',
          'Finished<done/>',
          'Finished',
        ][Math.floor(next() * 9)]!;
        onText(text);
        return {
          text,
          usage: external
            ? { input: 10, output: 10, cost: next() * 0.2 }
            : null,
          cut: next() < 0.1,
        };
      } finally {
        if (step.role === 'worker') active--;
      }
    };
    const external = new ExternalModels({
      send,
      models: [{ id: 'paid', input: 1, output: 15 }],
      maxCost: 1,
      maxRequests: 5,
      onCost: (value) => (cost += value),
      timeout: 60,
    });
    const controller = new AbortController();
    const stop = setTimeout(
      () => controller.abort(new Error('stopped')),
      1_500,
    );
    let last = chat();
    const team = new ExternalTeam({
      local: new LocalModel(send, 0.1),
      external,
      web: createWebTool({
        ids: ['x'],
        t,
        signal: controller.signal,
        search: async () => {
          if (next() < 0.2) throw new Error('search failed');
          return [{ title: 'T', url: 'https://example.org/a', text: 'x' }];
        },
      }),
      workers,
      instructions: 'x',
      status: null,
      t,
      timeout: 60,
    });
    const problem = await team
      .run({
        chat: last,
        today: '2026-12-23',
        signal: controller.signal,
        onChat: (value) => (last = value),
        onLive: () => {},
      })
      .then(
        () => null,
        (error: Error) => error,
      );
    clearTimeout(stop);
    // What is stored can always be read again.
    expect(externalChatSchema.safeParse(last).success).toBe(true);
    expect(external.requests).toBeLessThanOrEqual(5);
    expect(cost).toBeLessThanOrEqual(1);
    expect(problem === null || 'message' in problem).toBe(true);
    // An answer that arrives after the end changes nothing any more.
    const ended = last;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(last).toBe(ended);
    return { most, workers, stopped: controller.signal.aborted };
  });
  const results = await Promise.all(runs);
  // Workers that hang are replaced, so a few more calls may still be open.
  for (const { most, workers } of results) if (!workers) expect(most).toBe(0);
  expect(results.some(({ most }) => most > 1)).toBe(true);
}, 20_000);

it('the internal team always ends, whatever the models do', async () => {
  const outcomes = await Promise.all(
    Array.from({ length: 60 }, async (_, seed) => {
      const next = random(seed + 100);
      const controller = new AbortController();
      const stop = setTimeout(
        () => controller.abort(new Error('stopped')),
        1_500,
      );
      const team = new InternalTeam({
        workers: seed % 9,
        retry: 0.1,
        timeout: 60,
        memory: { read: async () => ({ global: [], project: [] }) },
        ask: async (_, context, signal) => {
          await new Promise((resolve) => setTimeout(resolve, next() * 4));
          signal.throwIfAborted();
          const dice = next();
          if (dice < 0.05) return never();
          if (dice < 0.25) throw new Error('busy');
          return {
            answer: 'ok',
            proposals: [],
            questions: [],
            applications: [],
            fields: [],
            nothingNew: false,
            // Workers and late leaders may answer with subtasks as well.
            subtasks:
              next() < 0.6
                ? Array.from({ length: Math.ceil(next() * 20) }, () => ({
                    title: 'x',
                    instructions: context.team?.role ?? 'x',
                  }))
                : [],
          } as never;
        },
      });
      return team
        .run({
          task: 'x',
          context: { documents: { global: '', project: '' } },
          signal: controller.signal,
        })
        .then(
          ({ team }) => team.length,
          (error: Error) => error.message,
        )
        .finally(() => clearTimeout(stop));
    }),
  );
  for (const outcome of outcomes)
    expect(
      typeof outcome === 'number'
        ? outcome <= 24
        : /^(busy|stopped|The agent took too long\.)$/.test(outcome),
    ).toBe(true);
}, 20_000);
