import {
  productivitySummary,
  type ProductivityDay,
} from '../../../packages/domain/src/index';
import { durationText } from './PomodoroPage';
import { formatDate, type T } from './ui';

export function ProductivityStats({
  days,
  locale,
  t,
}: {
  days: ProductivityDay[];
  locale: string;
  t: T;
}) {
  const summary = productivitySummary(days);
  const points = days.filter(
    (day) => day.complete && day.studySeconds !== null && day.weight !== null,
  );
  const maxX = points.reduce(
    (max, day) => Math.max(max, day.studySeconds! / 3600),
    1,
  );
  const minY = points.reduce((min, day) => Math.min(min, day.weight!), 0);
  const maxY = points.reduce((max, day) => Math.max(max, day.weight!), 1);
  const x = (hours: number) => 55 + (hours / maxX) * 620;
  const y = (weight: number) => 225 - ((weight - minY) / (maxY - minY)) * 195;
  const number = (value: number | null) =>
    value === null
      ? '—'
      : value.toLocaleString(locale, { maximumFractionDigits: 2 });
  return (
    <section
      className="panel productivity-stats"
      aria-label={t('studyCorrelation')}
    >
      <h2>{t('studyCorrelation')}</h2>
      {days.some((day) => day.recalculated) && (
        <p className="subtle">{t('studyReplayedHistoryHint')}</p>
      )}
      {days.some((day) => day.reason === 'legacy') && (
        <p className="subtle">{t('studyEctsHistoryHint')}</p>
      )}
      {days.some((day) => day.reason === 'missing-ects') && (
        <p className="subtle">{t('studyMissingEcts')}</p>
      )}
      <dl className="productivity-summary">
        <div>
          <dt>{t('studyTrackedTime')}</dt>
          <dd>{durationText(summary.hours * 3600)}</dd>
        </div>
        <div>
          <dt>{t('studyWeightedDone')}</dt>
          <dd>{number(summary.weight)}</dd>
        </div>
        <div>
          <dt>{t('studyProductivity')}</dt>
          <dd>
            {number(summary.ratio)} <small>{t('studyUnitsPerHour')}</small>
          </dd>
        </div>
        <div>
          <dt>{t('studyPearson')}</dt>
          <dd>
            {number(summary.correlation)} <small>n = {summary.n}</small>
          </dd>
        </div>
      </dl>
      {summary.correlation === null && (
        <p className="subtle">{t('studyCorrelationInsufficient')}</p>
      )}
      {points.length > 0 && (
        <svg
          className="study-scatter"
          viewBox="0 0 760 280"
          role="img"
          aria-label={t('studyCorrelation')}
        >
          <line
            x1={55}
            x2={675}
            y1={y(0)}
            y2={y(0)}
            className="statistics-zero"
          />
          <line
            x1={55}
            x2={55}
            y1={30}
            y2={225}
            className="statistics-gridline"
          />
          {[0, maxX].map((hours) => (
            <text
              key={hours}
              x={x(hours)}
              y={245}
              textAnchor={hours ? 'end' : 'start'}
            >
              {number(hours)} h
            </text>
          ))}
          {[minY, maxY].map((weight) => (
            <text key={weight} x={45} y={y(weight) + 4} textAnchor="end">
              {number(weight)}
            </text>
          ))}
          <text x={365} y={274} textAnchor="middle">
            {t('studyHoursAxis')}
          </text>
          {points.map((day) => (
            <circle
              key={day.date}
              cx={x(day.studySeconds! / 3600)}
              cy={y(day.weight!)}
              r={5}
              className="study-scatter-point"
              tabIndex={0}
            >
              <title>
                {formatDate(day.date, locale)} ·{' '}
                {durationText(day.studySeconds!)} · {number(day.weight)}{' '}
                {t('studyWeightedDone')}
              </title>
            </circle>
          ))}
        </svg>
      )}
      <p className="subtle">{t('studyCorrelationHint')}</p>
    </section>
  );
}
