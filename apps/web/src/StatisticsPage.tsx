import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ChartNoAxesCombined, ChevronDown } from 'lucide-react';
import {
  bufferScenarioOptions,
  dailyPaceHistory,
  paceHistoryPageSchema,
  type PaceHistoryEntry,
  type DailyPace,
  type Workspace,
  productivityDays,
  type PomodoroSnapshot,
  type ProductivityDay,
  replayLocalPaceHistory,
  dailyReplayedWork,
} from '../../../packages/domain/src/index';
import { apiRequest } from './push';
import { readLocalPaceHistory } from './statistics-store';
import {
  BufferComparison,
  useBufferScenario,
  scenarioBuffer,
} from './BufferComparison';
import { PaceValue } from './PaceValue';
import { errorText, formatDate, type T } from './ui';
import { usePomodoro } from './usePomodoro';
import { ProductivityStats } from './ProductivityStats';
import { durationText } from './PomodoroPage';
import { StudyEffort } from './StudyEffort';

export function StatisticsPage({
  workspace,
  today,
  account,
  revision,
  freeDays,
  t,
}: {
  workspace: Workspace;
  today: string;
  account?: string;
  revision?: number;
  freeDays?: string[];
  t: T;
}) {
  const locale = workspace.preferences.locale;
  const timer = usePomodoro();
  const [serverStudy, setServerStudy] = useState<PomodoroSnapshot | null>(null);
  const [history, setHistory] = useState<PaceHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [scenario, changeScenario] = useBufferScenario(
    'back-on-track:statistics-buffer:v1',
    bufferScenarioOptions,
    account,
  );
  const [courseId, setCourseId] = useState('');
  const [period, setPeriod] = useState('all');
  const [page, setPage] = useState(0);
  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setError('');
      try {
        const entries: PaceHistoryEntry[] = [];
        if (!account)
          entries.push(...replayLocalPaceHistory(readLocalPaceHistory()));
        else {
          let before: string | null = null;
          do {
            const response = paceHistoryPageSchema.parse(
              await apiRequest(
                `/api/statistics${before ? `?before=${before}` : ''}`,
                'GET',
                undefined,
                account,
              ),
            );
            if (cancelled) return;
            if (response.study) setServerStudy(response.study);
            entries.push(...response.entries);
            if (response.nextBefore && before && response.nextBefore >= before)
              throw new Error('Invalid history cursor');
            before = response.nextBefore;
          } while (before);
        }
        if (!cancelled)
          setHistory(entries.sort((a, b) => a.date.localeCompare(b.date)));
      } catch (error) {
        if (!cancelled) setError(errorText(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [account, revision, today, retry]);
  const courses = [
    ...new Map(
      history.flatMap((entry) =>
        entry.courses.map((course) => [course.id, course.name] as const),
      ),
    ).entries(),
  ];
  const paceDays = dailyPaceHistory(
    history,
    today,
    scenarioBuffer(scenario, freeDays),
    courseId || undefined,
  );
  const study = timer?.snapshot ?? serverStudy;
  const productivity = study
    ? productivityDays(study, today, dailyReplayedWork(history, today))
    : [];
  const studyByDate = new Map(productivity.map((day) => [day.date, day]));
  const timeline = new Map(paceDays.map((day) => [day.date, day]));
  for (const day of productivity)
    if (!timeline.has(day.date))
      timeline.set(day.date, {
        date: day.date,
        days: null,
        ects: 0,
        included: 0,
        total: 0,
        incomplete: false,
        carriedForward: false,
      });
  const allDays = [...timeline.values()].sort((a, b) =>
    a.date.localeCompare(b.date),
  );
  const days = period === 'all' ? allDays : allDays.slice(-Number(period));
  const selectedDates = new Set(days.map((day) => day.date));
  const selectedProductivity = productivity.filter((day) =>
    selectedDates.has(day.date),
  );
  const hoursByDate = new Map(
    productivity
      .filter((day) => day.studySeconds !== null)
      .map((day) => [day.date, day.studySeconds! / 3600]),
  );
  const pages = Math.max(1, Math.ceil(days.length / 31));
  const currentPage = Math.min(page, pages - 1);
  const rows = [...days]
    .reverse()
    .slice(currentPage * 31, (currentPage + 1) * 31);
  return (
    <>
      <p className="subtle">{t('statisticsSubtitle')}</p>
      <BufferComparison
        options={bufferScenarioOptions}
        scenario={scenario}
        onChange={changeScenario}
        t={t}
        locale={locale}
      />
      <div className="statistics-filters">
        <label className="field">
          <span>{t('statisticsScope')}</span>
          <select
            value={courseId}
            onChange={(event) => {
              setCourseId(event.target.value);
              setPage(0);
            }}
          >
            <option value="">{t('statisticsOverall')}</option>
            {courses.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('statisticsPeriod')}</span>
          <select
            value={period}
            onChange={(event) => {
              setPeriod(event.target.value);
              setPage(0);
            }}
          >
            <option value="all">{t('statisticsAllHistory')}</option>
            <option value="30">{t('statisticsLast30')}</option>
            <option value="90">{t('statisticsLast90')}</option>
          </select>
        </label>
      </div>
      {error && (
        <div className="alert error" role="alert">
          <span>{error}</span>
          <button className="secondary" onClick={() => setRetry((v) => v + 1)}>
            {t('statisticsRetry')}
          </button>
        </div>
      )}
      {loading && <p role="status">{t('statisticsLoading')}</p>}
      {!loading && !error && !days.length && (
        <section className="panel statistics-empty">
          <h2>{t('statisticsNoHistory')}</h2>
          <p>{t('statisticsNoHistoryHint')}</p>
        </section>
      )}
      {days.length > 0 && (
        <>
          <section
            className="panel statistics-chart-panel"
            aria-label={t('statisticsChart')}
          >
            <h2>{t('statisticsChart')}</h2>
            <p className="subtle">{t('statisticsSignHint')}</p>
            {study && (
              <p className="statistics-legend">
                <span className="pace-key">{t('coursePace')}</span>
                <span className="study-key">{t('studyOverallHours')}</span>
              </p>
            )}
            <PaceHistoryChart
              days={days}
              locale={locale}
              t={t}
              studyHours={study ? hoursByDate : undefined}
              workByDate={study && !courseId ? studyByDate : undefined}
            />
          </section>
          <section className="panel" aria-label={t('statisticsDailyValues')}>
            <h2>{t('statisticsDailyValues')}</h2>
            <div className="pace-table-wrapper">
              <table className="pace-table statistics-table">
                <caption>{t('statisticsEndOfDay')}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t('statisticsDate')}</th>
                    <th scope="col">{t('coursePace')}</th>
                    {!courseId && <th scope="col">{t('includedEcts')}</th>}
                    {study && <th scope="col">{t('studyTrackedTime')}</th>}
                    {study && !courseId && (
                      <>
                        <th scope="col">{t('studyWeightedDone')}</th>
                        <th scope="col">{t('studyUnitsPerHour')}</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((day) => (
                    <tr key={day.date}>
                      <th scope="row">
                        <time dateTime={day.date}>
                          {formatDate(day.date, locale)}
                        </time>
                        {day.carriedForward && (
                          <small className="muted">
                            {t('statisticsUnchanged')}
                          </small>
                        )}
                      </th>
                      <td>
                        {day.days === null ? (
                          <span className="muted">
                            {t('statisticsUnavailable')}
                          </span>
                        ) : (
                          <PaceValue days={day.days} t={t} locale={locale} />
                        )}
                        {day.incomplete && (
                          <small className="muted">
                            {t('statisticsProvisional')}
                          </small>
                        )}
                      </td>
                      {!courseId && (
                        <td>
                          {day.ects.toLocaleString(locale)} ECTS{' '}
                          <small className="muted">
                            {day.included}/{day.total} {t('courses')}
                          </small>
                        </td>
                      )}
                      {study && (
                        <td>
                          {studyByDate.get(day.date)?.studySeconds != null
                            ? durationText(
                                studyByDate.get(day.date)!.studySeconds ?? 0,
                              )
                            : '—'}
                          {studyByDate.has(day.date) &&
                            !studyByDate.get(day.date)!.complete && (
                              <small className="muted">
                                {t(
                                  studyByDate.get(day.date)!.reason ===
                                    'baseline'
                                    ? 'studyBaseline'
                                    : studyByDate.get(day.date)!.reason ===
                                        'missing-inputs'
                                      ? 'studyMissingInputs'
                                      : studyByDate.get(day.date)!.reason ===
                                          'study-untracked'
                                        ? 'studyTimeUnknown'
                                        : studyByDate.get(day.date)!.reason ===
                                            'legacy'
                                          ? 'studyLegacyWork'
                                          : studyByDate.get(day.date)!
                                                .reason === 'missing-ects'
                                            ? 'studyMissingEcts'
                                            : 'studyPartialDay',
                                )}
                              </small>
                            )}
                        </td>
                      )}
                      {study && !courseId && (
                        <>
                          <td>
                            {studyByDate
                              .get(day.date)
                              ?.weight?.toLocaleString(locale, {
                                maximumFractionDigits: 2,
                              }) ?? '—'}
                          </td>
                          <td>
                            {studyByDate
                              .get(day.date)
                              ?.ratio?.toLocaleString(locale, {
                                maximumFractionDigits: 2,
                              }) ?? '—'}
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 && (
              <div className="statistics-pagination">
                <button
                  className="secondary"
                  disabled={currentPage === 0}
                  onClick={() => setPage(currentPage - 1)}
                >
                  {t('statisticsNewer')}
                </button>
                <span>
                  {currentPage + 1} / {pages}
                </span>
                <button
                  className="secondary"
                  disabled={currentPage === pages - 1}
                  onClick={() => setPage(currentPage + 1)}
                >
                  {t('statisticsOlder')}
                </button>
              </div>
            )}
          </section>
          {study && !courseId && (
            <ProductivityStats
              days={selectedProductivity}
              locale={locale}
              t={t}
            />
          )}
          {study && courseId && (
            <p className="subtle">{t('studyOverallOnlyHint')}</p>
          )}
        </>
      )}
      <p className="subtle statistics-history-note">
        {t('statisticsHistoryHint')}
      </p>
      <StudyEffort workspace={workspace} samples={study?.effort ?? []} t={t} />
    </>
  );
}

function PaceHistoryChart({
  days,
  locale,
  t,
  studyHours,
  workByDate,
}: {
  days: DailyPace[];
  locale: string;
  t: T;
  studyHours?: Map<string, number>;
  workByDate?: Map<string, ProductivityDay>;
}) {
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const selectedIndex = Math.max(
    0,
    selectedDate
      ? days.findIndex((day) => day.date === selectedDate)
      : days.length - 1,
  );
  const selected = days[selectedIndex]!;
  const width = 760,
    height = 280,
    left = 52,
    right = studyHours ? 66 : 20,
    top = 20,
    bottom = 36;
  const bound =
    days.reduce((max, day) => Math.max(max, Math.abs(day.days ?? 0)), 1) * 1.15;
  const x = (i: number) =>
    days.length === 1
      ? (width + left - right) / 2
      : left + (i * (width - left - right)) / (days.length - 1);
  const y = (v: number) =>
    top + ((bound - v) / (2 * bound)) * (height - top - bottom);
  const path = days
    .map((day, i) =>
      day.days === null
        ? ''
        : `${i === 0 || days[i - 1]!.days === null ? 'M' : 'L'}${x(i)},${y(day.days)}`,
    )
    .join(' ');
  const labels = [
    ...new Set([0, Math.floor((days.length - 1) / 2), days.length - 1]),
  ];
  const maxHours = Math.max(
    1,
    ...days.map((day) => studyHours?.get(day.date) ?? 0),
  );
  const studyY = (value: number) =>
    height - bottom - (value / maxHours) * (height - top - bottom);
  const studyPath = days
    .map((day, i) =>
      !studyHours?.has(day.date)
        ? ''
        : `${i === 0 || !studyHours.has(days[i - 1]!.date) ? 'M' : 'L'}${x(i)},${studyY(studyHours.get(day.date)!)}`,
    )
    .join(' ');
  return (
    <>
      <svg
        className="statistics-chart"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-labelledby="pace-history-chart-title"
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const at =
            (((event.clientX - box.left) / box.width) * width - left) /
            (width - left - right);
          const index = Math.max(
            0,
            Math.min(days.length - 1, Math.round(at * (days.length - 1))),
          );
          setSelectedDate(days[index]!.date);
        }}
      >
        <title id="pace-history-chart-title">
          {t('statisticsChart')} · {t('statisticsSignHint')}
        </title>
        {[-bound, 0, bound].map((value) => (
          <g key={value}>
            <line
              className={
                value === 0 ? 'statistics-zero' : 'statistics-gridline'
              }
              x1={left}
              x2={width - right}
              y1={y(value)}
              y2={y(value)}
            />
            <text x={left - 8} y={y(value) + 4} textAnchor="end">
              {value > 0 ? '+' : ''}
              {value.toLocaleString(locale, { maximumFractionDigits: 1 })}
            </text>
          </g>
        ))}
        <path d={path} className="statistics-line" />
        {studyHours && (
          <>
            <path d={studyPath} className="statistics-study-line" />
            {[0, maxHours].map((value) => (
              <text key={value} x={width - right + 8} y={studyY(value) + 4}>
                {value.toLocaleString(locale, { maximumFractionDigits: 1 })} h
              </text>
            ))}
            <text x={width - right + 8} y={height / 2}>
              {t('studyHoursShort')}
            </text>
          </>
        )}
        {labels.map((i) => (
          <text
            key={i}
            x={x(i)}
            y={height - 8}
            textAnchor={
              i === 0 && days.length > 1
                ? 'start'
                : i === days.length - 1 && days.length > 1
                  ? 'end'
                  : 'middle'
            }
          >
            {new Date(`${days[i]!.date}T12:00:00Z`).toLocaleDateString(locale, {
              day: 'numeric',
              month: 'short',
              year: '2-digit',
              timeZone: 'Europe/Berlin',
            })}
          </text>
        ))}
        <line
          className="statistics-gridline"
          x1={x(selectedIndex)}
          x2={x(selectedIndex)}
          y1={top}
          y2={height - bottom}
        />
        {selected.days !== null && (
          <circle
            cx={x(selectedIndex)}
            cy={y(selected.days)}
            r={5}
            className={
              selected.days < 0
                ? 'statistics-point negative'
                : 'statistics-point positive'
            }
          />
        )}
        {studyHours?.has(selected.date) && (
          <circle
            cx={x(selectedIndex)}
            cy={studyY(studyHours.get(selected.date)!)}
            r={5}
            className="statistics-study-point"
          />
        )}
      </svg>
      <label className="field statistics-day-picker">
        <span>{t('statisticsInspectDay')}</span>
        <input
          id="statistics-day"
          type="range"
          min={0}
          max={days.length - 1}
          step={1}
          value={selectedIndex}
          aria-valuetext={formatDate(selected.date, locale)}
          onChange={(event) =>
            setSelectedDate(days[Number(event.target.value)]!.date)
          }
        />
      </label>
      <output
        className="statistics-selection"
        htmlFor="statistics-day"
        aria-live="polite"
      >
        <time dateTime={selected.date}>
          {formatDate(selected.date, locale)}
        </time>
        {selected.days === null ? (
          <span>{t('statisticsUnavailable')}</span>
        ) : (
          <PaceValue days={selected.days} t={t} locale={locale} />
        )}
        {selected.incomplete && (
          <small className="muted">{t('statisticsProvisional')}</small>
        )}
        {studyHours && (
          <span>
            {t('studyTrackedTime')}:{' '}
            {studyHours.has(selected.date)
              ? durationText(studyHours.get(selected.date)! * 3600)
              : '—'}
          </span>
        )}
        {workByDate && (
          <span>
            {t('studyWeightedDone')}:{' '}
            {workByDate
              .get(selected.date)
              ?.weight?.toLocaleString(locale, { maximumFractionDigits: 2 }) ??
              '—'}{' '}
            · {t('studyUnitsPerHour')}:{' '}
            {workByDate
              .get(selected.date)
              ?.ratio?.toLocaleString(locale, { maximumFractionDigits: 2 }) ??
              '—'}
          </span>
        )}
      </output>
    </>
  );
}

/**
 * Statistics as a section of the Exams page, closed until clicked. The
 * history is only fetched once it is opened. A #statistics link opens it.
 */
export function StatisticsToggle({
  t,
  children,
}: {
  t: T;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(() => location.hash === '#statistics');
  const section = useRef<HTMLElement>(null);
  const body = useId();
  useEffect(() => {
    const follow = () => {
      if (location.hash !== '#statistics') return;
      setOpen(true);
      section.current?.scrollIntoView({ block: 'start' });
    };
    follow();
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, []);
  return (
    <section className="statistics-toggle" ref={section}>
      <h2>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={body}
          onClick={() => setOpen(!open)}
        >
          <ChartNoAxesCombined size={18} />
          {t('statistics')}
          <ChevronDown size={18} className="statistics-chevron" />
        </button>
      </h2>
      {open && <div id={body}>{children}</div>}
    </section>
  );
}
