// Two answers side by side. Nothing here says which variant wrote which.
import { useState } from 'react';
import {
  checkPoints,
  CRITERIA,
  noScores,
  pairs,
  ratingId,
  type Experiment,
  type ExperimentRun,
  type Rating,
  type Scores,
} from '../../../packages/domain/src/experiment';
import { ratingList } from './experiments';
import type { MessageKey } from './i18n';
import { Markdown } from './Markdown';
import type { PrivateVaultController } from './private-vault-controller';
import { errorText, fill, type T } from './ui';

const NAMES: Record<(typeof CRITERIA)[number], MessageKey> = {
  correctness: 'rateCorrectness',
  completeness: 'rateCompleteness',
  sources: 'rateSources',
};
const blank = (): [Scores, Scores] => [{ ...noScores }, { ...noScores }];

export function CompareAnswers({
  vault,
  experiment,
  runs,
  ratings,
  t,
}: {
  vault: PrivateVaultController;
  experiment: Experiment;
  runs: ExperimentRun[];
  ratings: Rating[];
  t: T;
}) {
  const [scores, setScores] = useState(blank);
  const [error, setError] = useState('');
  const all = pairs(experiment, runs);
  const rated = new Set(ratings.map(({ id }) => id));
  const open = all.filter((pair) => !rated.has(ratingId(pair, '')));
  const pair = open[0];
  if (!all.length) return <p className="subtle">{t('rateNothing')}</p>;
  if (!pair) return <p>{t('rateDone')}</p>;
  const task = experiment.tasks[pair.task]!;
  const shown = pair.runs.map((id) => runs.find((run) => run.id === id)!);
  const rate = (pick: Rating['pick']) => {
    setScores(blank());
    ratingList
      .save(vault, [
        {
          ...{ id: ratingId(pair, ''), experiment: experiment.id, by: '' },
          ...{ runs: pair.runs, pick, scores, at: new Date().toISOString() },
        },
      ])
      .catch((failure: unknown) => setError(errorText(failure)));
  };
  return (
    <div className="compare" key={pair.key}>
      <p>
        <strong>{task.question}</strong>
      </p>
      <p className="subtle">{fill(t('rateLeft'), { count: open.length })}</p>
      {task.expected && (
        <details>
          <summary>{t('taskExpected')}</summary>
          <p className="expected-answer">{task.expected}</p>
        </details>
      )}
      <div className="compare-answers">
        {shown.map((run, side) => {
          const name = t(side ? 'rateSecond' : 'rateFirst');
          return (
            <article key={run.id} aria-label={name}>
              <h3>{name}</h3>
              <Markdown text={run.answer} />
              {run.document && (
                <details>
                  <summary>{run.document.title}</summary>
                  <Markdown text={run.document.markdown} />
                </details>
              )}
              {run.sources.length > 0 && (
                <details>
                  <summary>
                    {t('rateSources')} ({run.sources.length})
                  </summary>
                  <ul>
                    {run.sources.map((source) => (
                      <li key={source}>{source}</li>
                    ))}
                  </ul>
                </details>
              )}
              {task.points.length > 0 && (
                <ul className="points" aria-label={t('taskPoints')}>
                  {checkPoints(task.points, run).map(({ point, found }) => (
                    <li key={point}>
                      {found ? '✓' : '✗'} {point}{' '}
                      <small>{t(found ? 'pointFound' : 'pointMissing')}</small>
                    </li>
                  ))}
                </ul>
              )}
              <div className="scores">
                {CRITERIA.map((one) => (
                  <label key={one}>
                    {t(NAMES[one])}
                    <select
                      aria-label={`${name}: ${t(NAMES[one])}`}
                      value={scores[side]![one] ?? ''}
                      onChange={(event) => {
                        const value = Number(event.target.value) || null;
                        setScores((before) => {
                          const next: [Scores, Scores] = [...before];
                          next[side] = { ...next[side]!, [one]: value };
                          return next;
                        });
                      }}
                    >
                      <option value="">–</option>
                      {[1, 2, 3, 4, 5].map((value) => (
                        <option key={value}>{value}</option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
            </article>
          );
        })}
      </div>
      <div className="button-row">
        <button type="button" className="primary" onClick={() => rate('first')}>
          {t('rateFirstBetter')}
        </button>
        <button type="button" className="secondary" onClick={() => rate('tie')}>
          {t('rateTie')}
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => rate('second')}
        >
          {t('rateSecondBetter')}
        </button>
      </div>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
