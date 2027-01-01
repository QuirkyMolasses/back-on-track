// What is compared, what it will take, and how much it may cost.
import { useState } from 'react';
import { plainModel } from '../../../packages/domain/src/ai-connection';
import {
  effortsOf,
  type Effort,
  type OfferedModel,
} from '../../../packages/domain/src/chat-models';
import {
  estimate,
  EXPERIMENT,
  experimentSchema,
  unpriced,
  type Arm,
  type Experiment,
  type ExperimentRun,
  type TestTask,
  type Variant,
} from '../../../packages/domain/src/experiment';
import {
  costOf,
  CURRENCIES,
  type ModelPrice,
  type RequestMeasure,
} from '../../../packages/domain/src/measure';
import { takeState, type SavedState } from './experiment-state';
import {
  firstRequest,
  modelsForAll,
  startExperiment,
  useRunning,
} from './experiments';
import { costText } from './MeasuredWork';
import { isOff } from './model-pick';
import { errorText, Field, fill, type T } from './ui';

export type ExperimentPlace = Omit<Parameters<typeof takeState>[0], 'tasks'>;
type Ready = {
  experiment: Experiment;
  state: SavedState;
  text: string;
};

/** KIT's list prices count where the user entered none. */
export const allPrices = (prices: ModelPrice[], offered: OfferedModel[]) => [
  ...prices,
  ...offered.flatMap(({ id, input, output }): ModelPrice[] =>
    input !== undefined &&
    output !== undefined &&
    !prices.some((one) => one.id === id)
      ? [
          {
            id,
            currency: '$',
            input,
            output,
            updatedAt: '2027-01-01T00:00:00Z',
          },
        ]
      : [],
  ),
];

export function ExperimentSetup({
  place,
  tasks,
  variants,
  experiments,
  runs,
  prices: entered,
  locale,
  t,
}: {
  place: ExperimentPlace;
  tasks: TestTask[];
  variants: Variant[];
  experiments: Experiment[];
  runs: ExperimentRun[];
  prices: ModelPrice[];
  locale: string;
  t: T;
}) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [compared, setCompared] = useState<string[]>(['current', 'lean']);
  const [models, setModels] = useState<string[]>([]);
  const [helperModel, setHelperModel] = useState('');
  const [effort, setEffort] = useState<Effort | ''>('');
  const [repetitions, setRepetitions] = useState(3);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<(typeof CURRENCIES)[number]>('€');
  const [tokens, setTokens] = useState('');
  const [ready, setReady] = useState<Ready | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = useRunning();
  const { vault, key } = place;
  const picked = tasks.filter(({ id }) => chosen.includes(id));
  const offered = modelsForAll(
    vault.account,
    picked.length ? picked.map(({ scope }) => scope) : ['personal'],
  ).filter(({ id }) => !isOff(vault.account, id));
  const used = models.filter((id) => offered.some((one) => one.id === id));
  const prices = allPrices(entered, offered);
  const efforts = effortsOf(used[0] ?? '').filter((level) =>
    used.every((id) => effortsOf(id).includes(level)),
  );
  /** Any change needs a new estimate. */
  const changed =
    <V,>(set: (value: V) => void) =>
    (value: V) => {
      setReady(null);
      setError('');
      set(value);
    };
  const toggle =
    (list: string[], set: (value: string[]) => void, id: string) =>
    (event: { target: { checked: boolean } }) =>
      changed(set)(
        event.target.checked ? [...list, id] : list.filter((one) => one !== id),
      );
  const amountOf = (text: string) => Number(text.trim().replace(',', '.'));

  async function prepare() {
    const at = new Date().toISOString();
    const arms: Arm[] = used.flatMap((model) =>
      variants
        .filter(({ id }) => compared.includes(id))
        .map(({ id, name, plan }) => ({
          ...{ variant: { id, name, plan }, model },
          ...(offered.some((one) => one.id === helperModel) && { helperModel }),
          ...(effort && efforts.includes(effort) && { effort }),
        })),
    );
    const parsed = experimentSchema.safeParse({
      ...{ id: crypto.randomUUID(), createdAt: at, updatedAt: at },
      ...{ tasks: picked, arms, repetitions, status: 'stopped' },
      limit: {
        ...(amount.trim() && {
          money: { amount: amountOf(amount), currency },
        }),
        ...(tokens.trim() && {
          tokens: Math.round(amountOf(tokens) * 1_000_000),
        }),
      },
    });
    if (!parsed.success) throw new Error(t('experimentInvalid'));
    const experiment = parsed.data;
    const count = picked.length * arms.length * repetitions;
    if (count > EXPERIMENT.runsEach)
      throw new Error(
        fill(t('experimentTooMany'), { count, most: EXPERIMENT.runsEach }),
      );
    const missing = experiment.limit.money
      ? unpriced(
          [...used, ...arms.flatMap(({ helperModel }) => helperModel ?? [])],
          prices,
          experiment.limit.money.currency,
        )
      : [];
    if (missing.length)
      throw new Error(
        fill(t('experimentUnpriced'), {
          ...{ models: missing.map(plainModel).join(', '), currency },
        }),
      );
    const state = await takeState({ ...place, tasks: picked });
    const past = experiments.flatMap((one) =>
      runs
        .filter((run) => run.experiment === one.id)
        .map((run) => ({
          ...{ run, arm: one.arms[run.arm]!, task: one.tasks[run.task]! },
        })),
    );
    let known = true;
    const requests: RequestMeasure[] = [];
    for (const task of picked)
      for (const arm of arms) {
        const guess = estimate(
          ...([arm, task, past] as const),
          await firstRequest({ vault, key, t }, state, task, arm),
        );
        known &&= guess.from > 0;
        requests.push({
          ...{ who: '', model: arm.model, ms: 0, held: 0, tries: 1 },
          ...{ estimated: true as const, parts: {} },
          usage: {
            input: guess.input * repetitions,
            output: guess.output * repetitions,
            ...{ cached: null, thinking: null, cost: null },
          },
        });
      }
    const cost = costOf(requests, prices);
    const sum = (of: 'input' | 'output') =>
      requests
        .reduce((all, { usage }) => all + usage[of], 0)
        .toLocaleString(locale, { maximumSignificantDigits: 2 });
    setReady({
      ...{ experiment, state },
      text: [
        fill(t('experimentEstimate'), {
          ...{ count, input: sum('input'), output: sum('output') },
        }),
        Object.keys(cost.amounts).length
          ? fill(t('experimentCost'), { cost: costText(cost, locale) })
          : '',
        cost.unknown.length
          ? fill(t('measureNoPrice'), {
              models: cost.unknown.map(plainModel).join(', '),
            })
          : '',
        t(known ? 'experimentFromRuns' : 'experimentRough'),
        fill(t('experimentGoesTo'), {
          services: [
            ...new Set(
              offered
                .filter(({ id }) => used.includes(id) || id === helperModel)
                .map(({ by }) => by),
            ),
          ].join(', '),
        }),
      ]
        .filter(Boolean)
        .join(' '),
    });
  }

  return (
    <section className="panel" aria-label={t('experimentNew')}>
      <h2>{t('experimentNew')}</h2>
      <p className="subtle">{t('experimentNewText')}</p>
      <fieldset className="choices">
        <legend>{t('tasksTitle')}</legend>
        {!tasks.length && <p className="subtle">{t('tasksNone')}</p>}
        {tasks.map(({ id, title }) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={chosen.includes(id)}
              onChange={toggle(chosen, setChosen, id)}
            />
            {title}
          </label>
        ))}
      </fieldset>
      <fieldset className="choices">
        <legend>{t('variantsTitle')}</legend>
        {variants.map(({ id, name }) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={compared.includes(id)}
              onChange={toggle(compared, setCompared, id)}
            />
            {name}
          </label>
        ))}
      </fieldset>
      <fieldset className="choices many">
        <legend>{t('experimentModels')}</legend>
        {offered.map(({ id, by }) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={used.includes(id)}
              onChange={toggle(models, setModels, id)}
            />
            <span>
              {plainModel(id)} <small>{by}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="form-grid">
        <Field label={t('experimentHelperModel')}>
          <select
            aria-label={t('experimentHelperModel')}
            value={helperModel}
            onChange={(event) => changed(setHelperModel)(event.target.value)}
          >
            <option value="">{t('experimentSameModel')}</option>
            {offered.map(({ id }) => (
              <option key={id} value={id}>
                {plainModel(id)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('experimentEffort')}>
          <select
            aria-label={t('experimentEffort')}
            value={effort}
            onChange={(event) =>
              changed(setEffort)(event.target.value as Effort | '')
            }
          >
            <option value="">{t('experimentEffortModel')}</option>
            {efforts.map((level) => (
              <option key={level}>{level}</option>
            ))}
          </select>
        </Field>
        <Field label={t('experimentRepetitions')}>
          <input
            type="number"
            min={1}
            max={EXPERIMENT.repetitions}
            value={repetitions}
            onChange={(event) =>
              changed(setRepetitions)(Number(event.target.value))
            }
          />
        </Field>
        <Field label={t('experimentLimit')}>
          <input
            inputMode="decimal"
            value={amount}
            onChange={(event) => changed(setAmount)(event.target.value)}
          />
        </Field>
        <Field label={t('pricesCurrency')}>
          <select
            aria-label={t('pricesCurrency')}
            value={currency}
            onChange={(event) =>
              changed(setCurrency)(event.target.value as typeof currency)
            }
          >
            {CURRENCIES.map((one) => (
              <option key={one}>{one}</option>
            ))}
          </select>
        </Field>
        <Field label={t('experimentTokenLimit')}>
          <input
            inputMode="decimal"
            value={tokens}
            onChange={(event) => changed(setTokens)(event.target.value)}
          />
        </Field>
      </div>
      {ready ? (
        <div className="alert info" role="status">
          <p>{ready.text}</p>
          <div className="button-row">
            <button
              type="button"
              className="primary"
              disabled={!!running}
              onClick={() => {
                startExperiment({ vault, key, t }, ready.experiment, {
                  ...{ prices, runs, state: ready.state },
                });
                setReady(null);
              }}
            >
              {t('experimentStart')}
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => setReady(null)}
            >
              {t('cancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className="button-row">
          <button
            type="button"
            className="primary"
            disabled={busy || !!running}
            onClick={() => {
              setBusy(true);
              setError('');
              prepare()
                .catch((failure: unknown) => setError(errorText(failure)))
                .finally(() => setBusy(false));
            }}
          >
            {t('experimentPrepare')}
          </button>
        </div>
      )}
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
