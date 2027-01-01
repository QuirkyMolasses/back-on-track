// Experiments so far: what each run took, the answers to rate, and a judge.
import { useRef, useState } from 'react';
import { plainModel } from '../../../packages/domain/src/ai-connection';
import {
  pairs,
  planned,
  ratingId,
  remaining,
  type Experiment,
  type ExperimentRun,
  type Rating,
} from '../../../packages/domain/src/experiment';
import {
  costOf,
  summed,
  type ModelPrice,
} from '../../../packages/domain/src/measure';
import { Decision } from './Decision';
import type { Place } from './experiment-state';
import { CompareAnswers } from './CompareAnswers';
import {
  forgetExperiment,
  judge,
  modelsForAll,
  ratingList,
  startExperiment,
  stopExperiment,
  useRunning,
} from './experiments';
import { allPrices, type ExperimentPlace } from './ExperimentSetup';
import type { MessageKey } from './i18n';
import { costText, MeasuredWork, seconds } from './MeasuredWork';
import { isOff } from './model-pick';
import { errorText, Field, fill, type Confirm, type T } from './ui';

const STATUS: Record<Experiment['status'], MessageKey> = {
  running: 'experimentBroken',
  done: 'experimentDone',
  stopped: 'experimentStopped',
  limit: 'experimentLimitReached',
  failed: 'experimentFailed',
};
type Shared = {
  place: ExperimentPlace;
  places: Place[];
  runs: ExperimentRun[];
  ratings: Rating[];
  prices: ModelPrice[];
  locale: string;
  confirm: Confirm;
  t: T;
};

export function ExperimentResults({
  experiments,
  ...shared
}: Shared & { experiments: Experiment[] }) {
  const { t } = shared;
  return (
    <section className="panel" aria-label={t('resultsTitle')}>
      <h2>{t('resultsTitle')}</h2>
      {!experiments.length && <p className="subtle">{t('resultsNone')}</p>}
      {[...experiments]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((experiment, index) => (
          <details
            key={experiment.id}
            className="measured-answer"
            open={index === 0}
          >
            <summary>
              {experiment.tasks.map(({ title }) => title).join(', ')}{' '}
              <small>
                {new Date(experiment.createdAt).toLocaleString(shared.locale, {
                  ...{ dateStyle: 'medium', timeStyle: 'short' },
                })}
              </small>
            </summary>
            <One {...shared} experiment={experiment} />
          </details>
        ))}
    </section>
  );
}

function One({
  experiment,
  place,
  places,
  runs: all,
  ratings: everyRating,
  prices: entered,
  locale,
  confirm,
  t,
}: Shared & { experiment: Experiment }) {
  const { vault, key } = place;
  const running = useRunning();
  const [error, setError] = useState('');
  const fail = (failure: unknown) => setError(errorText(failure));
  const mine = running?.experiment === experiment.id ? running : null;
  const runs = all.filter((run) => run.experiment === experiment.id);
  const ratings = everyRating.filter((one) => one.experiment === experiment.id);
  const left = remaining(experiment, runs).length;
  const offered = modelsForAll(
    vault.account,
    experiment.tasks.map(({ scope }) => scope),
  );
  const prices = allPrices(entered, offered);
  return (
    <>
      {mine ? (
        <div role="status">
          <p>
            {fill(t('experimentRunning'), {
              ...{ number: Math.min(mine.done + 1, mine.all), all: mine.all },
            })}{' '}
            {mine.waiting}
          </p>
          <progress value={mine.done} max={mine.all} />
          <div className="button-row">
            <button
              type="button"
              className="secondary"
              onClick={stopExperiment}
            >
              {t('experimentStop')}
            </button>
          </div>
        </div>
      ) : (
        <>
          <p>
            {t(STATUS[experiment.status])} {experiment.problem ?? ''}{' '}
            {fill(t('experimentRuns'), {
              done: planned(experiment).length - left,
              all: planned(experiment).length,
            })}
          </p>
          <div className="button-row">
            {left > 0 && (
              <button
                type="button"
                className="secondary"
                disabled={!!running}
                onClick={() =>
                  startExperiment({ vault, key, t }, experiment, {
                    ...{ prices, runs },
                  })
                }
              >
                {t('experimentContinue')}
              </button>
            )}
            <button
              type="button"
              className="text-button"
              onClick={() =>
                confirm(t('experimentDelete'), () => {
                  forgetExperiment(vault, experiment.id).catch(fail);
                })
              }
            >
              {t('delete')}
            </button>
          </div>
        </>
      )}
      <h3>{t('rateTitle')}</h3>
      <p className="subtle">{t('rateText')}</p>
      {/* Else a result could be seen before the other answers are there. */}
      {!mine && (
        <>
          <CompareAnswers {...{ vault, experiment, runs, ratings, t }} />
          <Judge
            {...{ place, experiment, runs, ratings, offered, confirm, t }}
          />
        </>
      )}
      {!mine && runs.length > 0 && (
        <details>
          <summary>{t('decisionTitle')}</summary>
          <Decision
            {...{ vault, experiment, runs, ratings, prices, places }}
            {...{ locale, confirm, t }}
          />
        </details>
      )}
      <details>
        <summary>{t('runsTitle')}</summary>
        <p className="subtle">{t('runsText')}</p>
        {[...runs]
          .sort((a, b) => a.at.localeCompare(b.at))
          .map((run) => {
            const arm = experiment.arms[run.arm]!;
            const { tokens } = summed(run.measured);
            const marks = [
              run.status === 'done' ? '' : t('runBroken'),
              ...run.incomparable.map((why) =>
                t(why === 'waited' ? 'runWaited' : 'runOtherModel'),
              ),
              run.web.fresh
                ? fill(t('runFresh'), { count: run.web.fresh })
                : '',
              run.web.reused
                ? fill(t('runReused'), { count: run.web.reused })
                : '',
            ].filter(Boolean);
            return (
              <details key={run.id} className="measured-answer">
                <summary>
                  {arm.variant.name} · {plainModel(arm.model)}{' '}
                  <small>
                    {experiment.tasks[run.task]!.title} #{run.repetition + 1} ·{' '}
                    {tokens.input.toLocaleString(locale)} +{' '}
                    {tokens.output.toLocaleString(locale)} {t('runTokens')} ·{' '}
                    {costText(costOf(run.measured.requests, prices), locale)} ·{' '}
                    {seconds(run.measured.ms, locale)}
                    {marks.length > 0 && ` · ${marks.join(' · ')}`}
                  </small>
                </summary>
                {run.error && <p className="alert error">{run.error}</p>}
                <MeasuredWork
                  {...{ measured: run.measured, prices, locale, t }}
                />
              </details>
            );
          })}
      </details>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** A model that rates too, if the user wants one. */
function Judge({
  place: { vault, key },
  experiment,
  runs,
  ratings,
  offered,
  confirm,
  t,
}: Pick<Shared, 'place' | 'runs' | 'ratings' | 'confirm' | 't'> & {
  experiment: Experiment;
  offered: ReturnType<typeof modelsForAll>;
}) {
  const choices = offered.filter(({ id }) => !isOff(vault.account, id));
  const [picked, setPicked] = useState('');
  const model = choices.find(({ id }) => id === picked) ?? choices[0];
  const [left, setLeft] = useState(0);
  const [error, setError] = useState('');
  const work = useRef<AbortController>(null);
  const all = pairs(experiment, runs);
  if (!all.length || !model) return null;
  const rated = new Set(ratings.map(({ id }) => id));
  const open = all.filter((pair) => !rated.has(ratingId(pair, model.id)));
  const run = async () => {
    const { signal } = (work.current = new AbortController());
    try {
      for (const [index, pair] of open.entries()) {
        setLeft(open.length - index);
        const [first, second] = pair.runs.map((id) =>
          runs.find((one) => one.id === id)!,
        );
        await ratingList.save(vault, [
          await judge(
            { vault, key, t },
            {
              ...{ model: model.id, pair, runs: [first!, second!], signal },
              task: experiment.tasks[pair.task]!,
            },
          ),
        ]);
      }
    } catch (failure) {
      if (!signal.aborted) setError(errorText(failure));
    } finally {
      setLeft(0);
    }
  };
  return (
    <details>
      <summary>{t('judgeTitle')}</summary>
      <p className="subtle">{t('judgeText')}</p>
      <Field label={t('judgeModel')}>
        <select
          aria-label={t('judgeModel')}
          value={model.id}
          disabled={left > 0}
          onChange={(event) => setPicked(event.target.value)}
        >
          {choices.map(({ id, by }) => (
            <option key={id} value={id}>
              {plainModel(id)} ({by})
            </option>
          ))}
        </select>
      </Field>
      <div className="button-row">
        {left > 0 ? (
          <button
            type="button"
            className="secondary"
            onClick={() => work.current?.abort()}
          >
            {t('experimentStop')} ({left})
          </button>
        ) : (
          <button
            type="button"
            className="secondary"
            disabled={!open.length}
            onClick={() => {
              setError('');
              confirm(
                fill(t('judgeAsk'), {
                  ...{ count: open.length, requests: open.length * 2 },
                  ...{ model: plainModel(model.id), provider: model.by },
                }),
                () => void run(),
              );
            }}
          >
            {t('judgeStart')}
          </button>
        )}
      </div>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}
