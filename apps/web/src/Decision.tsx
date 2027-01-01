// What came of an experiment, per variant, and putting one of them to use.
import { useState } from 'react';
import { plainModel } from '../../../packages/domain/src/ai-connection';
import {
  MEASURES,
  summarise,
  type ContextChoice,
  type Finding,
  type Spread,
} from '../../../packages/domain/src/decision';
import {
  CRITERIA,
  EXPERIMENT,
  type Arm,
  type Experiment,
  type ExperimentRun,
  type Rating,
} from '../../../packages/domain/src/experiment';
import type { ModelPrice } from '../../../packages/domain/src/measure';
import { backToCurrent, choiceList, putToUse } from './context-choices';
import type { Place } from './experiment-state';
import type { MessageKey } from './i18n';
import { seconds } from './MeasuredWork';
import type { PrivateVaultController } from './private-vault-controller';
import { errorText, fill, type Confirm, type T } from './ui';

const QUALITY: Record<Finding, MessageKey> = {
  few: 'findingFew',
  unclear: 'findingUnclear',
  more: 'findingBetter',
  less: 'findingWorse',
};
const AMOUNT: Record<Finding, MessageKey> = {
  few: 'findingFew',
  unclear: 'findingUnclear',
  more: 'findingMore',
  less: 'findingLess',
};
const NAMES: Record<
  (typeof MEASURES)[number] | (typeof CRITERIA)[number],
  MessageKey
> = {
  ...{ tokens: 'decisionTokens', cost: 'measureCost', time: 'measureTime' },
  correctness: 'rateCorrectness',
  completeness: 'rateCompleteness',
  sources: 'rateSources',
};

/** What is in use now, and the one click back. */
export function InUse({
  vault,
  places,
  t,
}: {
  vault: PrivateVaultController;
  places: Place[];
  t: T;
}) {
  const choices = choiceList.useList(vault);
  const [error, setError] = useState('');
  const where = ({ id }: ContextChoice) =>
    id === 'all'
      ? t('useEverywhere')
      : id === 'subagents'
        ? t('useSubagents')
        : (places.find(({ scope }) => scope === id)?.name ?? id);
  return (
    <section className="panel" aria-label={t('useTitle')}>
      <h2>{t('useTitle')}</h2>
      {choices.length ? (
        <>
          <ul className="plain-list">
            {choices.map((choice) => (
              <li key={choice.id}>
                <span>
                  {choice.variant.name} <small>{where(choice)}</small>
                </span>
              </li>
            ))}
          </ul>
          <div className="button-row">
            <button
              type="button"
              className="primary"
              onClick={() => {
                setError('');
                backToCurrent(vault).catch((failure: unknown) =>
                  setError(errorText(failure)),
                );
              }}
            >
              {t('useBack')}
            </button>
          </div>
        </>
      ) : (
        <p>{t('useCurrent')}</p>
      )}
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function Decision({
  vault,
  experiment,
  runs,
  ratings,
  prices,
  places,
  locale,
  confirm,
  t,
}: {
  vault: PrivateVaultController;
  experiment: Experiment;
  runs: ExperimentRun[];
  ratings: Rating[];
  prices: ModelPrice[];
  places: Place[];
  locale: string;
  confirm: Confirm;
  t: T;
}) {
  const [error, setError] = useState('');
  const [place, setPlace] = useState('');
  const { arms, comparisons, tasks } = summarise(
    ...([experiment, runs, ratings, prices] as const),
  );
  const models = new Set(
    experiment.arms.map(({ model, helperModel }) => `${model}|${helperModel}`),
  );
  const nameOf = ({ variant, model }: Arm) =>
    models.size > 1 ? `${variant.name} · ${plainModel(model)}` : variant.name;
  const number = (value: number) =>
    value.toLocaleString(locale, { maximumFractionDigits: 0 });
  const range = (
    spread: Spread | null,
    show: (value: number) => string,
    guess = '',
  ) =>
    spread ? (
      <>
        {guess}
        {show(spread.mean)}
        {spread.count > 1 && (
          <small>
            {show(spread.min)} – {show(spread.max)}
          </small>
        )}
      </>
    ) : (
      '–'
    );
  const share = (value: number) => `${Math.round(value * 100)} %`;
  const grade = (value: number) =>
    value.toLocaleString(locale, { maximumFractionDigits: 1 });
  const money = (currency: string) => (value: number) =>
    `${currency} ${value.toLocaleString(locale, { maximumSignificantDigits: 3 })}`;
  const rows: [string, (arm: (typeof arms)[number]) => React.ReactNode][] = [
    [t('decisionRuns'), ({ runs }) => runs],
    [t('measureFailures'), ({ failed }) => failed],
    ...(arms.some(({ incomparable }) => incomparable)
      ? ([[t('decisionLeftOut'), ({ incomparable }) => incomparable]] as [
          string,
          (arm: (typeof arms)[number]) => React.ReactNode,
        ][])
      : []),
    ...CRITERIA.map((one): (typeof rows)[number] => [
      `${t(NAMES[one])} (1–5)`,
      ({ scores }) => range(scores[one], grade),
    ]),
    [t('decisionPoints'), ({ points }) => range(points, share)],
    [
      t('measureCost'),
      ({ costs, estimated }) =>
        costs.length
          ? costs.map(({ currency, ...spread }) => (
              <div key={currency}>
                {range(spread, money(currency), estimated ? '≈ ' : '')}
              </div>
            ))
          : t('decisionNoPrice'),
    ],
    [
      t('measureInput'),
      ({ input, estimated }) => range(input, number, estimated ? '≈ ' : ''),
    ],
    [
      t('measureCached'),
      ({ cached }) => (cached ? range(cached, number) : t('measureUnsaid')),
    ],
    [
      t('measureOutput'),
      ({ output, estimated }) => range(output, number, estimated ? '≈ ' : ''),
    ],
    [
      t('measureThinking'),
      ({ thinking }) =>
        thinking ? range(thinking, number) : t('measureUnsaid'),
    ],
    [
      t('measureTime'),
      ({ time }) => range(time, (value) => seconds(value, locale)),
    ],
  ];
  const act = (arm: Arm, where: ContextChoice['id'], text: string) =>
    confirm(fill(t('useAsk'), { name: arm.variant.name, where: text }), () => {
      setError('');
      putToUse(vault, arm.variant, where).catch((failure: unknown) =>
        setError(errorText(failure)),
      );
    });
  const few = comparisons.some(
    ({ quality, measures }) =>
      quality === 'few' || Object.values(measures).includes('few'),
  );
  const used = places.find(({ scope }) => scope === place);
  return (
    <div className="decision">
      <p className="subtle">{t('decisionText')}</p>
      <div className="measure-table">
        <table>
          <thead>
            <tr>
              <th scope="col">{t('decisionPerRun')}</th>
              {arms.map(({ arm }, index) => (
                <th key={index} scope="col">
                  {nameOf(arm)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([name, cell]) => (
              <tr key={name}>
                <th scope="row">{name}</th>
                {arms.map((arm, index) => (
                  <td key={index}>{cell(arm)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {few && (
        <p className="alert info">
          {fill(t('decisionFew'), { count: EXPERIMENT.enough })}
        </p>
      )}
      {comparisons.map(
        ({ arm, base, votes, own, rated, quality, measures }) => (
          <div key={arm}>
            <h4>
              {fill(t('decisionAgainst'), {
                ...{ name: nameOf(experiment.arms[arm]!) },
                ...{ base: nameOf(experiment.arms[base]!) },
              })}
            </h4>
            <ul>
              <li>
                {t('decisionQuality')}: {t(QUALITY[quality])} (
                {fill(t('decisionVotes'), { ...votes, own, rated })})
              </li>
              {MEASURES.map((measure) => (
                <li key={measure}>
                  {t(NAMES[measure])}:{' '}
                  {t(
                    measures[measure]
                      ? AMOUNT[measures[measure]]
                      : 'findingNone',
                  )}
                </li>
              ))}
            </ul>
          </div>
        ),
      )}
      <p className="subtle">{fill(t('decisionTasks'), { count: tasks })}</p>
      <h4>{t('useChoose')}</h4>
      <label className="use-place">
        {t('usePlace')}
        <select
          aria-label={t('usePlace')}
          value={place}
          onChange={(event) => setPlace(event.target.value)}
        >
          <option value="">–</option>
          {places.map(({ scope, name }) => (
            <option key={scope} value={scope}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {[
        ...new Map(
          experiment.arms.map((arm) => [arm.variant.id, arm] as const),
        ).values(),
      ].map((arm) => (
        <div
          key={arm.variant.id}
          className="button-row"
          role="group"
          aria-label={arm.variant.name}
        >
          <strong>{arm.variant.name}</strong>
          <button
            type="button"
            className="secondary"
            onClick={() => act(arm, 'all', t('useEverywhere'))}
          >
            {t('useEverywhere')}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => act(arm, 'subagents', t('useSubagents'))}
          >
            {t('useSubagents')}
          </button>
          {used && (
            <button
              type="button"
              className="secondary"
              onClick={() =>
                act(arm, used.scope as ContextChoice['id'], used.name)
              }
            >
              {fill(t('useOnlyIn'), { place: used.name })}
            </button>
          )}
        </div>
      ))}
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
