// What an experiment showed, and which variant the user put to use. Nothing
// here switches by itself.
import { z } from 'zod';
import { agentScopeSchema, type AgentScope } from './agent-scope';
import { CURRENT, type ContextPlan } from './context-plan';
import {
  checkPoints,
  CRITERIA,
  EXPERIMENT,
  variantSchema,
  type Experiment,
  type ExperimentRun,
  type Rating,
  type Scores,
} from './experiment';
import { costOf, summed, type ModelPrice } from './measure';

/** Mean and range, so that chance can be seen. */
export type Spread = { mean: number; min: number; max: number; count: number };
export function spreadOf(values: number[]): Spread | null {
  if (!values.length) return null;
  return {
    mean: values.reduce((sum, value) => sum + value, 0) / values.length,
    ...{ min: Math.min(...values), max: Math.max(...values) },
    count: values.length,
  };
}

/** How likely chance alone splits a fair coin at least this unevenly. */
export function signTest(up: number, down: number) {
  const all = up + down;
  let ways = 1;
  let tail = 0;
  for (let k = 0; k <= Math.min(up, down); k++) {
    tail += ways;
    ways = (ways * (all - k)) / (k + 1);
  }
  return Math.min(1, (2 * tail) / 2 ** all);
}
export type Finding = 'few' | 'unclear' | 'more' | 'less';
/** Whether one side wins more often than chance would explain. */
export const finding = (up: number, down: number, pairs: number): Finding =>
  pairs < EXPERIMENT.enough
    ? 'few'
    : signTest(up, down) >= 0.05
      ? 'unclear'
      : up > down
        ? 'more'
        : 'less';

type Votes = { better: number; tie: number; worse: number };
export const MEASURES = ['tokens', 'cost', 'time'] as const;
type Measures = Record<(typeof MEASURES)[number], Finding | null>;

export function summarise(
  experiment: Experiment,
  runs: ExperimentRun[],
  ratings: Rating[],
  prices: ModelPrice[],
) {
  const mine = runs.filter((run) => run.experiment === experiment.id);
  const fair = ({ incomparable }: ExperimentRun) =>
    !incomparable.includes('otherModel');
  const good = mine.filter((run) => run.status === 'done' && fair(run));
  const byId = new Map(good.map((run) => [run.id, run]));
  const tokens = (run: ExperimentRun) => summed(run.measured).tokens;
  const cost = (run: ExperimentRun) => costOf(run.measured.requests, prices);
  const value = {
    tokens: (run) => tokens(run).input + tokens(run).output,
    /** Only where all of it is known, in one currency. */
    cost: (run) => {
      const { amounts, unknown } = cost(run);
      const known = Object.values(amounts);
      return unknown.length || known.length !== 1 ? null : known[0]!;
    },
    time: (run) =>
      run.incomparable.includes('waited') ? null : run.measured.ms,
  } satisfies Record<string, (run: ExperimentRun) => number | null>;

  /** One word per pair: the user's own, else what the judges say. */
  const words = new Map<string, Rating[]>();
  for (const rating of ratings)
    if (rating.experiment === experiment.id) {
      const pair = [...rating.runs].sort().join('|');
      words.set(pair, [...(words.get(pair) ?? []), rating]);
    }
  const decided = [...words.values()].flatMap((all) => {
    const own = all.filter(({ by }) => !by);
    const counted = own.length ? own : all;
    const pair = counted[0]!.runs.map((id) => byId.get(id));
    if (!pair[0] || !pair[1]) return [];
    /** Above 0: the first run of the pair is better. */
    const lead = counted.reduce(
      (sum, { pick, runs: shown }) =>
        sum +
        (pick === 'tie'
          ? 0
          : (pick === 'first') === (shown[0] === pair[0]!.id)
            ? 1
            : -1),
      0,
    );
    return [
      { pair: [pair[0], pair[1]] as const, lead, own: own.length > 0, counted },
    ];
  });

  const currencies = [
    ...new Set(good.flatMap((run) => Object.keys(cost(run).amounts))),
  ] as ('$' | '€')[];
  const arms = experiment.arms.map((arm, index) => {
    const here = good.filter((run) => run.arm === index);
    const all = mine.filter((run) => run.arm === index);
    const over = (of: (run: ExperimentRun) => number | null) =>
      spreadOf(here.map(of).filter((one) => one !== null));
    const scores = Object.fromEntries(
      CRITERIA.map((one) => [
        one,
        spreadOf(
          decided.flatMap(({ counted }) =>
            counted.flatMap(({ runs: shown, scores }) =>
              shown.flatMap((id, side) =>
                byId.get(id)?.arm === index
                  ? [(scores[side] as Scores)[one] ?? []].flat()
                  : [],
              ),
            ),
          ),
        ),
      ]),
    ) as Record<(typeof CRITERIA)[number], Spread | null>;
    return {
      arm,
      runs: here.length,
      failed: all.filter(({ status }) => status === 'failed').length,
      incomparable: all.filter((run) => run.status === 'done' && !fair(run))
        .length,
      input: over((run) => tokens(run).input),
      cached: over((run) => tokens(run).cached),
      output: over((run) => tokens(run).output),
      thinking: over((run) => tokens(run).thinking),
      time: over(value.time),
      costs: currencies.flatMap((currency) => {
        const spread = over((run) =>
          cost(run).unknown.length ? null : (cost(run).amounts[currency] ?? 0),
        );
        return spread ? [{ currency, ...spread }] : [];
      }),
      estimated: here.some((run) => tokens(run).estimated > 0),
      points: over((run) => {
        const { points } = experiment.tasks[run.task]!;
        return points.length
          ? checkPoints(points, run).filter(({ found }) => found).length /
              points.length
          : null;
      }),
      scores,
    };
  });

  /** The others are held against "Current" if it took part. */
  const baseFor = (index: number) => {
    const isCurrent = (one: number) =>
      experiment.arms[one]!.variant.id === 'current';
    const all = experiment.arms.map((_, one) => one).filter(isCurrent);
    const { model } = experiment.arms[index]!;
    return (
      all.find((one) => experiment.arms[one]!.model === model) ?? all[0] ?? 0
    );
  };
  const comparisons = experiment.arms.flatMap((_, index) => {
    const base = baseFor(index);
    if (base === index) return [];
    const votes: Votes = { better: 0, tie: 0, worse: 0 };
    let own = 0;
    for (const one of decided) {
      const side = one.pair.findIndex((run) => run.arm === index);
      if (side < 0 || one.pair[1 - side]!.arm !== base) continue;
      const lead = side ? -one.lead : one.lead;
      votes[lead > 0 ? 'better' : lead < 0 ? 'worse' : 'tie']++;
      if (one.own) own++;
    }
    const measures = Object.fromEntries(
      MEASURES.map((measure) => {
        const pairs = good
          .filter((run) => run.arm === index)
          .flatMap((run) => {
            const other = good.find(
              ({ arm, task, repetition }) =>
                arm === base &&
                task === run.task &&
                repetition === run.repetition,
            );
            const a = value[measure](run);
            const b = other ? value[measure](other) : null;
            return a === null || b === null ? [] : [Math.sign(a - b)];
          });
        return [
          measure,
          pairs.length
            ? finding(
                pairs.filter((one) => one > 0).length,
                pairs.filter((one) => one < 0).length,
                pairs.length,
              )
            : null,
        ];
      }),
    ) as Measures;
    const rated = votes.better + votes.tie + votes.worse;
    return [
      {
        ...{ arm: index, base, votes, rated, own, measures },
        quality: finding(votes.better, votes.worse, rated),
      },
    ];
  });
  return { arms, comparisons, tasks: experiment.tasks.length };
}
export type Summary = ReturnType<typeof summarise>;

/** Where a variant is used: everywhere, by all subagents, or in one place. */
export const contextChoiceSchema = z.strictObject({
  id: z.union([z.literal('all'), z.literal('subagents'), agentScopeSchema]),
  variant: variantSchema.omit({ updatedAt: true }),
  changedAt: z.iso.datetime(),
});
export type ContextChoice = z.infer<typeof contextChoiceSchema>;
export type Plans = { plan: ContextPlan; helperPlan: ContextPlan };
/** The nearest choice counts; without one it is "Current". */
export function plansFor(choices: ContextChoice[], scope: AgentScope): Plans {
  const chosen = (id: ContextChoice['id']) =>
    choices.find((choice) => choice.id === id)?.variant.plan;
  const whole = chosen(scope) ?? chosen('all');
  return {
    plan: whole ?? CURRENT,
    helperPlan: whole ?? chosen('subagents') ?? CURRENT,
  };
}
