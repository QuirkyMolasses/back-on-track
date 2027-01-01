import { expect, it } from 'vitest';
import { CURRENT, LEAN } from '../packages/domain/src/context-plan';
import {
  finding,
  plansFor,
  signTest,
  spreadOf,
  summarise,
  type ContextChoice,
} from '../packages/domain/src/decision';
import {
  noScores,
  pairs,
  planned,
  ratingId,
  runId,
  VARIANTS,
  type Experiment,
  type ExperimentRun,
  type Rating,
} from '../packages/domain/src/experiment';

const at = '2027-01-01T10:00:00.000Z';
const experiment: Experiment = {
  ...{ id: '22222222-2222-4222-8222-222222222222', createdAt: at },
  ...{ updatedAt: at, repetitions: 6, limit: {}, status: 'done' },
  tasks: [
    {
      ...{ id: '11111111-1111-4111-8111-111111111111', title: 'Lenses' },
      ...{ question: 'How?', scope: 'personal', place: '', documents: null },
      ...{ before: [], expected: '', points: ['light', 'mirror'] },
      updatedAt: at,
    },
  ],
  arms: VARIANTS.map(({ id, name, plan }) => ({
    ...{ variant: { id, name, plan }, model: 'own:a' },
  })),
};
/** The lean arm takes half as much; its time once had to wait. */
const runs = planned(experiment).map((one): ExperimentRun => ({
  ...{ id: runId(experiment.id, one), experiment: experiment.id, ...one },
  ...{ at, status: 'done', answer: 'Light.', sources: [] },
  measured: {
    ms: 1_000,
    work: [],
    requests: [
      {
        ...{ who: '', model: 'own:a', ms: 1, held: 0, tries: 1, parts: {} },
        usage: {
          input: (one.arm ? 500 : 1_000) + one.repetition,
          ...{ output: 10, cached: null, thinking: null, cost: null },
        },
      },
    ],
  },
  web: { reused: 0, fresh: 0 },
  incomparable: one.arm && !one.repetition ? ['waited'] : [],
}));
/** `by` prefers this arm in every pair. */
const rate = (by: string, arm: number): Rating[] =>
  pairs(experiment, runs).map((pair) => ({
    ...{ id: ratingId(pair, by), experiment: experiment.id, by, at },
    runs: pair.runs,
    pick:
      runs.find(({ id }) => id === pair.runs[0])!.arm === arm
        ? 'first'
        : 'second',
    scores: [{ ...noScores, correctness: 4 }, { ...noScores }],
  }));
const price = {
  ...{ id: 'own:a', currency: '€' as const, input: 1, output: 1 },
  updatedAt: at,
};

it('tells chance from a difference', () => {
  expect(signTest(6, 0)).toBeCloseTo(0.03125);
  expect(signTest(3, 3)).toBe(1);
  expect(finding(5, 0, 5)).toBe('few');
  expect(finding(6, 0, 6)).toBe('more');
  expect(finding(1, 9, 10)).toBe('less');
  expect(finding(4, 2, 6)).toBe('unclear');
  expect(spreadOf([])).toBeNull();
});

it('sums up each variant with its spread', () => {
  const { arms, comparisons } = summarise(experiment, runs, rate('', 1), [
    price,
  ]);
  expect(arms.map(({ runs }) => runs)).toEqual([6, 6]);
  expect(arms[1]!.input).toEqual({
    ...{ mean: 502.5, min: 500 },
    max: 505,
    count: 6,
  });
  expect(arms[1]!.time!.count).toBe(5);
  expect(arms[0]!.points!.mean).toBe(0.5);
  expect(arms[0]!.cached).toBeNull();
  expect(comparisons).toMatchObject([
    {
      ...{ arm: 1, base: 0, quality: 'more', own: 6 },
      votes: { better: 6, tie: 0, worse: 0 },
      measures: { tokens: 'less', cost: 'less', time: 'few' },
    },
  ]);
});

it('counts the user before the judge, and never guesses a cost', () => {
  const { arms, comparisons } = summarise(
    experiment,
    runs,
    [...rate('judge', 0), ...rate('', 1)],
    [],
  );
  expect(comparisons[0]).toMatchObject({ quality: 'more', own: 6 });
  expect(comparisons[0]!.measures.cost).toBeNull();
  expect(arms[0]!.costs).toEqual([]);
  const judged = summarise(experiment, runs, rate('judge', 0), []);
  expect(judged.comparisons[0]).toMatchObject({ quality: 'less', own: 0 });
});

it('leaves out runs of another model and says so', () => {
  const mixed = runs.map((run, index) =>
    index ? run : { ...run, incomparable: ['otherModel' as const] },
  );
  const { arms, comparisons } = summarise(experiment, mixed, rate('', 1), [
    price,
  ]);
  expect(arms[0]).toMatchObject({ runs: 5, incomparable: 1 });
  expect(comparisons[0]).toMatchObject({ quality: 'few', rated: 5 });
});

it('uses a variant only where the user said so', () => {
  const choice = (id: ContextChoice['id'], plan = LEAN): ContextChoice => ({
    ...{ id, variant: { id: 'x', name: 'X', plan }, changedAt: at },
  });
  const project = 'project:33333333-3333-4333-8333-333333333333' as const;
  const same = (plan: typeof LEAN) => ({ plan, helperPlan: plan });
  expect(plansFor([], 'personal')).toEqual(same(CURRENT));
  expect(plansFor([choice('all')], 'personal')).toEqual(same(LEAN));
  expect(plansFor([choice('subagents')], 'personal')).toEqual({
    ...{ plan: CURRENT, helperPlan: LEAN },
  });
  expect(plansFor([choice(project)], 'personal')).toEqual(same(CURRENT));
  expect(plansFor([choice(project)], project)).toEqual(same(LEAN));
  expect(plansFor([choice('all'), choice(project, CURRENT)], project)).toEqual(
    same(CURRENT),
  );
});
