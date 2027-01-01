import { describe, expect, it } from 'vitest';
import { LEAN } from '../packages/domain/src/context-plan';
import {
  checkPoints,
  estimate,
  joinVerdicts,
  judgeMaterial,
  judgeTask,
  noScores,
  pairs,
  planned,
  readVerdict,
  remaining,
  runId,
  spending,
  unpriced,
  VARIANTS,
  type Experiment,
  type ExperimentRun,
  type TestTask,
} from '../packages/domain/src/experiment';
import type {
  ModelPrice,
  RequestMeasure,
} from '../packages/domain/src/measure';

const at = '2027-01-01T10:00:00.000Z';
const task: TestTask = {
  ...{ id: '11111111-1111-4111-8111-111111111111', title: 'Lenses' },
  ...{ question: 'How do lenses work?', scope: 'personal', place: 'Personal' },
  ...{ documents: null, before: [], expected: 'They bend light.' },
  ...{ points: ['bend light', 'focus | focal point'], updatedAt: at },
};
const arms = VARIANTS.map(({ id, name, plan }) => ({
  ...{ variant: { id, name, plan }, model: 'own:a' },
}));
const experiment: Experiment = {
  ...{ id: '22222222-2222-4222-8222-222222222222', createdAt: at },
  ...{ updatedAt: at, tasks: [task, task], arms, repetitions: 2, limit: {} },
  status: 'running',
};
const request = (input: number, output: number): RequestMeasure => ({
  ...{ who: '', model: 'own:a', ms: 1, held: 0, tries: 1, parts: {} },
  usage: { input, output, cached: null, thinking: null, cost: null },
});
const run = (
  place: { task: number; arm: number; repetition: number },
  more: Partial<ExperimentRun> = {},
): ExperimentRun => ({
  ...{ id: runId(experiment.id, place), experiment: experiment.id, ...place },
  ...{ at, status: 'done', answer: 'Lenses bend  **light**.', sources: [] },
  measured: { ms: 1, requests: [request(100, 10)], work: [] },
  ...{ web: { reused: 0, fresh: 0 }, incomparable: [], ...more },
});

describe('an experiment', () => {
  it('lets each variant begin equally often', () => {
    const order = planned(experiment);
    expect(order).toHaveLength(8);
    const first = order.filter((_, index) => index % 2 === 0);
    expect(first.map(({ arm }) => arm).sort()).toEqual([0, 0, 1, 1]);
  });
  it('does again only what broke off, and keeps what that took', () => {
    const [one, two] = planned(experiment);
    const broken = run(two!, { status: 'stopped' });
    broken.id += '#1';
    expect(remaining(experiment, [run(one!), broken])).toHaveLength(7);
  });
  it('stays within its limit, with what is on its way', () => {
    const price: ModelPrice = {
      ...{ id: 'own:a', currency: '€', input: 1, output: 10, updatedAt: at },
    };
    const guard = spending(
      { money: { amount: 1, currency: '€' } },
      [price],
      [request(500_000, 0)],
    );
    // 300,000 characters are 100,000 tokens: 0.1 €, and 0.1 € of answer.
    const first = guard.reserve('own:a', 300_000, 10_000);
    const second = guard.reserve('own:a', 300_000, 10_000);
    expect(first && second).toBeTruthy();
    expect(guard.reserve('own:a', 300_000, 10_000)).toBeNull();
    first!();
    first!();
    expect(guard.reserve('own:a', 300_000, 10_000)).not.toBeNull();
    expect(
      spending({ tokens: 1_000 }, []).reserve('own:a', 3_000, 1),
    ).toBeNull();
    expect(unpriced(['own:a', 'kit-b'], [price], '€')).toEqual(['kit-b']);
    expect(unpriced(['own:a'], [price], '$')).toEqual(['own:a']);
  });
  it('compares answers to the same task, without a fixed side', () => {
    const runs = planned(experiment).map((one) => run(one));
    const all = pairs(experiment, runs);
    expect(all).toHaveLength(4);
    expect(pairs(experiment, runs)).toEqual(all);
    expect(pairs(experiment, runs.slice(1))).toHaveLength(3);
  });
  it('finds expected points word for word', () => {
    const found = checkPoints(task.points, run(planned(experiment)[0]!));
    expect(found.map((one) => one.found)).toEqual([true, false]);
  });
  it('goes by earlier runs of the same kind', () => {
    const one = run({ task: 0, arm: 0, repetition: 0 });
    const past = [{ arm: arms[0]!, task, run: one }];
    expect(estimate(arms[0]!, task, past, 50)).toEqual({
      ...{ input: 100, output: 10, from: 1 },
    });
    expect(estimate(arms[1]!, task, past, 50)).toMatchObject({
      ...{ input: 250, from: 0 },
    });
    expect(arms[1]!.variant.plan).toEqual(LEAN);
  });
});

describe('a judge', () => {
  const first = {
    pick: 'first' as const,
    scores: [
      { correctness: 5, completeness: 4, sources: null },
      { correctness: 2, completeness: 2, sources: null },
    ] as const,
  };
  it('is not told the variants', () => {
    const [one, two] = [0, 1].map((arm) =>
      run({ task: 0, arm, repetition: 0 }),
    );
    const told = judgeTask(task) + judgeMaterial(task, [one!, two!]);
    expect(told).not.toMatch(/\blean\b|\bcurrent\b|own:a|22222222/i);
    expect(told).toContain('They bend light.');
  });
  it('is read, and taken for undecided when the order decided', () => {
    const verdict = readVerdict(
      'PICK: FIRST\nFIRST: correctness 5, completeness 4, sources -\nSECOND: correctness 2, completeness 2, sources -\nWHY: Clearer.',
    )!;
    expect(verdict).toEqual({ ...first, why: 'Clearer.' });
    expect(joinVerdicts(verdict, verdict).pick).toBe('tie');
    const swapped = {
      pick: 'second' as const,
      scores: [verdict.scores[1], verdict.scores[0]] as [
        typeof noScores,
        typeof noScores,
      ],
    };
    expect(joinVerdicts(verdict, swapped)).toEqual(verdict);
    expect(readVerdict('Both are fine.')).toBeNull();
  });
});
