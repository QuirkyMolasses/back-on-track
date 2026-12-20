import { useEffect, useId, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  dayNumber,
  muscleGroups,
  fitnessDate,
  fitnessProgress,
  fitnessTrainingDays,
  fitnessDayCredits,
  fitnessRequirements,
  totalFitnessUnits,
  fitnessAccounting,
  type MuscleGroup,
  type FitnessState,
  type FitnessAction,
  type FitnessOutcome,
} from '../../../packages/domain/src/index';
import type { useFitness } from './useFitness';
import { formatDate, type T } from './ui';
import { armFitnessSound, playFitnessSound } from './fitness-feedback';
import './fitness.css';

export const fitnessDaysText = (value: number, locale: string) => {
  const rounded = Math.round(value * 10) / 10;
  return (rounded === 0 ? 0 : rounded).toLocaleString(locale, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: 'exceptZero',
  });
};
const groupKey = (g: MuscleGroup) => `fitnessGroup_${g}` as const;
type Feedback = FitnessOutcome & { id: string; group?: MuscleGroup };
function NumericEdit({
  value,
  label,
  positive = false,
  onSave,
  onGesture,
  t,
}: {
  value: number;
  label: string;
  positive?: boolean;
  onSave: (value: number) => void;
  onGesture?: () => void;
  t: T;
}) {
  const [draft, setDraft] = useState(String(value)),
    [focused, setFocused] = useState(false),
    [invalid, setInvalid] = useState(false);
  const dirty = useRef(false);
  useEffect(() => {
    if (!focused) setDraft(String(value));
  }, [value, focused]);
  function save() {
    setFocused(false);
    if (!dirty.current) return;
    dirty.current = false;
    const n = draft.trim() === '' && !positive ? 0 : Number(draft);
    if (
      (draft.trim() === '' && positive) ||
      !Number.isFinite(n) ||
      n < 0 ||
      n > 1_000_000 ||
      (positive && n === 0)
    ) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    if (n !== value) onSave(n);
  }
  return (
    <span className="fitness-number-field">
      <input
        type="number"
        inputMode="decimal"
        min={positive ? 0.000001 : 0}
        max={1_000_000}
        step="any"
        aria-label={label}
        aria-invalid={invalid}
        value={draft}
        onFocus={() => {
          setFocused(true);
          dirty.current = Number(draft) !== value;
          onGesture?.();
        }}
        onChange={(e) => {
          dirty.current = true;
          setDraft(e.target.value);
          setInvalid(false);
        }}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
      {invalid && (
        <small className="fitness-input-error" role="alert">
          {t('fitnessInvalidNumber')}
        </small>
      )}
    </span>
  );
}
function MainNumber({
  value,
  feedback,
  locale,
}: {
  value: number;
  feedback: Feedback | null;
  locale: string;
}) {
  const [display, setDisplay] = useState(value);
  useEffect(() => {
    if (
      !feedback ||
      Math.abs(feedback.toDays - value) > 1e-8 ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      setDisplay(value);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const step = (now: number) => {
      const part = Math.min(1, (now - start) / 450);
      setDisplay(
        feedback.fromDays +
          (value - feedback.fromDays) * (1 - Math.pow(1 - part, 3)),
      );
      if (part < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [value, feedback]);
  return <span>{fitnessDaysText(display, locale)}</span>;
}
export function FitnessPage({
  store,
  account,
  locale,
  t,
}: {
  store: ReturnType<typeof useFitness>;
  account?: string;
  locale: string;
  t: T;
}) {
  const [feedback, setFeedback] = useState<Feedback | null>(null),
    [neutral, setNeutral] = useState(''),
    [targetTiming, setTargetTiming] = useState<'today' | 'tomorrow'>('today'),
    [correctionDate, setCorrectionDate] = useState(''),
    [correcting, setCorrecting] = useState(false);
  const soundEnabled = useRef(true);
  soundEnabled.current = store.state?.sound ?? true;
  const feedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(feedbackTimer.current), []);
  if (!store.state)
    return (
      <section className="fitness-dashboard">
        <h1>{t('fitnessTitle')}</h1>
        {store.error ? (
          <div className="fitness-error" role="alert">
            {store.error}
            <button className="secondary" onClick={() => void store.refresh()}>
              {t('fitnessRetry')}
            </button>
          </div>
        ) : (
          <p role="status">{t('fitnessLoading')}</p>
        )}
      </section>
    );
  const state = store.state,
    today = fitnessDate(state.timeZone),
    progress = fitnessProgress(state);
  const aerobic =
    state.activities.find((a) => a.date === today)?.aerobicMinutes ?? 0;
  const accounting = fitnessAccounting(state);
  const selectedDay =
    state.days.find((d) => d.date === correctionDate) ??
    state.days.at(-2) ??
    state.days[0]!;
  const recordedRequirement = totalFitnessUnits(selectedDay.requirements) / 7;
  const correctionDelta =
    selectedDay.date < today ? recordedRequirement - progress.daily : 0;
  const correctionChanges =
    JSON.stringify(selectedDay.requirements) !==
    JSON.stringify(fitnessRequirements(state.targets));
  const number = (n: number) =>
    n.toLocaleString(locale, { maximumFractionDigits: 3 });
  const signed = Math.round(progress.overallDays * 10),
    tone = signed > 0 ? 'positive' : signed < 0 ? 'negative' : 'neutral';
  const bound = Math.max(7, Math.ceil(Math.abs(progress.overallDays) / 7) * 7),
    position = Math.max(
      0,
      Math.min(100, 50 + (progress.overallDays / bound) * 50),
    );
  const arm = () => {
    if (soundEnabled.current) armFitnessSound();
  };
  async function perform(action: FitnessAction) {
    setFeedback(null);
    clearTimeout(feedbackTimer.current);
    arm();
    const result = await store.change(action);
    if (!result) return;
    if (result.celebrate && result.deltaMinutes > 0) {
      const event = {
        ...result,
        id: crypto.randomUUID(),
        group: action.type === 'muscle' ? action.group : undefined,
      };
      setFeedback(event);
      setNeutral('');
      if (soundEnabled.current) playFitnessSound();
      clearTimeout(feedbackTimer.current);
      feedbackTimer.current = setTimeout(() => setFeedback(null), 1400);
    } else if (result.deltaMinutes > 0) setNeutral(t('fitnessNeutralSaved'));
    else setNeutral('');
  }
  function configure(
    fields: Extract<FitnessAction, { type: 'settings' }>['fields'],
  ) {
    setFeedback(null);
    setNeutral('');
    clearTimeout(feedbackTimer.current);
    void store.change({
      type: 'settings',
      fields,
      ...(targetTiming === 'today' &&
      (fields.aerobicWeekly !== undefined || fields.muscles)
        ? { recalculateDate: today }
        : {}),
    });
  }
  async function correctDay() {
    setFeedback(null);
    setNeutral('');
    clearTimeout(feedbackTimer.current);
    setCorrecting(true);
    try {
      await store.change({
        type: 'requirements',
        date: selectedDay.date,
        configId: state.configId,
        previous: selectedDay.requirements,
      });
    } finally {
      setCorrecting(false);
    }
  }
  return (
    <section className="fitness-dashboard" aria-label={t('fitnessTitle')}>
      <header className="fitness-heading">
        <div>
          <h1>{t('fitnessTitle')}</h1>
          <p className="subtle">{t('fitnessSubtitle')}</p>
        </div>
        <span className="subtle fitness-save-state" role="status">
          {store.loading
            ? t('fitnessLoading')
            : store.pending
              ? t('fitnessSaving')
              : account
                ? t('fitnessCloudSaved')
                : t('fitnessLocalSaved')}
        </span>
      </header>
      {store.error && (
        <div className="fitness-error" role="alert">
          <p>
            {t('fitnessStatusError')} {store.error}
          </p>
          <button className="secondary" onClick={() => void store.refresh()}>
            {t('fitnessRetry')}
          </button>
          {store.failed && (
            <button
              className="secondary"
              onClick={() => void store.discardRejected()}
            >
              {t('fitnessDiscard')}
            </button>
          )}
        </div>
      )}
      <div
        className={`fitness-hero ${tone} ${feedback ? 'fitness-pulse' : ''}`}
      >
        <div
          className="fitness-main-value"
          data-testid="fitness-overall"
          aria-label={`${fitnessDaysText(progress.overallDays, locale)} ${t('fitnessDays')}`}
        >
          <MainNumber
            value={progress.overallDays}
            feedback={feedback}
            locale={locale}
          />
          <span className="fitness-days-unit">{t('fitnessDays')}</span>
        </div>
        <p className="fitness-hero-label">
          {t(
            signed > 0
              ? 'fitnessAhead'
              : signed < 0
                ? 'fitnessBehind'
                : 'fitnessOnTarget',
          )}
        </p>
        {feedback && (
          <span key={feedback.id} className="fitness-float" role="status">
            +
            {feedback.deltaDays.toLocaleString(locale, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
            })}{' '}
            {t('fitnessDays')}
          </span>
        )}
        <div
          className="fitness-scale"
          role="meter"
          aria-label={t('fitnessProgressScale')}
          aria-valuemin={-bound}
          aria-valuemax={bound}
          aria-valuenow={progress.overallDays}
          aria-valuetext={`${fitnessDaysText(progress.overallDays, locale)} ${t('fitnessDays')}`}
        >
          <span
            className="fitness-scale-fill"
            style={{
              left: `${Math.min(50, position)}%`,
              width: `${Math.abs(position - 50)}%`,
            }}
          />
          <span className="fitness-zero" />
        </div>
        <div className="fitness-scale-labels">
          <span>−{bound}</span>
          <span>0</span>
          <span>+{bound}</span>
        </div>
      </div>
      <section className="fitness-aerobic" aria-label={t('fitnessAerobic')}>
        <div>
          <h2>{t('fitnessAerobic')}</h2>
          <small className="subtle">
            {state.targets.aerobicWeekly.toLocaleString(locale)}{' '}
            {t('fitnessMinutesWeek')}
          </small>
        </div>
        <span
          className={`fitness-small-days ${progress.aerobicDays < 0 ? 'negative' : progress.aerobicDays > 0 ? 'positive' : 'neutral'}`}
          data-testid="fitness-aerobic-days"
        >
          {fitnessDaysText(progress.aerobicDays, locale)}{' '}
          <small>{t('fitnessDays')}</small>
        </span>
        <label className="fitness-aerobic-input">
          <span>{t('fitnessTodayMinutes')}</span>
          <NumericEdit
            value={aerobic}
            label={t('fitnessTodayMinutes')}
            t={t}
            onGesture={arm}
            onSave={(minutes) =>
              void perform({
                type: 'aerobic',
                date: today,
                minutes,
                previous: aerobic,
              })
            }
          />
        </label>
      </section>
      <p className="subtle fitness-aerobic-hint">
        {t('fitnessAerobicHint')} {t('fitnessSaveHint')}
      </p>
      <section className="fitness-strength" aria-label={t('fitnessStrength')}>
        <h2>{t('fitnessStrength')}</h2>
        {muscleGroups
          .filter((g) => state.targets.muscles[g].enabled)
          .map((group) => (
            <MuscleRow
              key={group}
              group={group}
              state={state}
              today={today}
              days={progress.muscles[group]}
              locale={locale}
              t={t}
              arm={arm}
              feedback={feedback}
              onChange={(action) => void perform(action)}
            />
          ))}
      </section>
      {neutral && (
        <p className="subtle fitness-neutral-confirmation" role="status">
          {neutral}
        </p>
      )}
      <FitnessChart state={state} locale={locale} t={t} />
      <section className="fitness-settings" aria-label={t('fitnessSettings')}>
        <h2>{t('fitnessSettings')}</h2>
        <label className="fitness-target-timing">
          <span>{t('fitnessTargetTiming')}</span>
          <select
            value={targetTiming}
            onChange={(e) =>
              setTargetTiming(e.target.value as 'today' | 'tomorrow')
            }
          >
            <option value="today">{t('fitnessApplyToday')}</option>
            <option value="tomorrow">{t('fitnessApplyTomorrow')}</option>
          </select>
        </label>
        <p className="subtle fitness-timing-hint">{t('fitnessTimingHint')}</p>
        <label className="fitness-target-aerobic">
          <span>{t('fitnessAerobicTarget')}</span>
          <NumericEdit
            positive
            value={state.targets.aerobicWeekly}
            label={t('fitnessAerobicTarget')}
            t={t}
            onSave={(aerobicWeekly) => configure({ aerobicWeekly })}
          />
        </label>
        <div className="fitness-setting-groups">
          {muscleGroups.map((group) => (
            <div className="fitness-setting-row" key={group}>
              <label>
                <input
                  type="checkbox"
                  checked={state.targets.muscles[group].enabled}
                  aria-label={`${t('fitnessTrack')} ${t(groupKey(group))}`}
                  onChange={(e) =>
                    configure({
                      muscles: { [group]: { enabled: e.target.checked } },
                    })
                  }
                />
                <span>{t(groupKey(group))}</span>
              </label>
              <NumericEdit
                positive
                value={state.targets.muscles[group].sessionMinutes}
                label={`${t(groupKey(group))} · ${t('fitnessSessionMinutes')}`}
                t={t}
                onSave={(sessionMinutes) =>
                  configure({ muscles: { [group]: { sessionMinutes } } })
                }
              />
              <small className="subtle">
                {(state.targets.muscles[group].enabled
                  ? 2 * state.targets.muscles[group].sessionMinutes
                  : 0
                ).toLocaleString(locale)}{' '}
                {t('fitnessMinutesWeek')}
              </small>
            </div>
          ))}
        </div>
        <dl className="fitness-target-totals">
          <div>
            <dt>{t('fitnessWeeklyTotal')}</dt>
            <dd>
              {progress.weekly.toLocaleString(locale, {
                maximumFractionDigits: 3,
              })}{' '}
              min
            </dd>
          </div>
          <div>
            <dt>{t('fitnessDailyTotal')}</dt>
            <dd>
              {progress.daily.toLocaleString(locale, {
                maximumFractionDigits: 3,
              })}{' '}
              min
            </dd>
          </div>
        </dl>
        <label className="fitness-sound">
          <input
            type="checkbox"
            checked={state.sound}
            onChange={(e) => configure({ sound: e.target.checked })}
          />
          {t('fitnessSound')}
        </label>
        <p className="subtle">
          {t('fitnessCalendar')}: {state.timeZone}
        </p>
        <details className="fitness-correction">
          <summary>{t('fitnessCorrectDay')}</summary>
          <p>{t('fitnessCorrectDayHint')}</p>
          <label>
            {t('fitnessCorrectionDate')}
            <input
              type="date"
              value={selectedDay.date}
              min={state.startedOn}
              max={today}
              onChange={(e) => setCorrectionDate(e.target.value)}
            />
          </label>
          <p>
            {t('fitnessRecordedRequirement')}:{' '}
            <strong>{number(recordedRequirement)} min</strong> →{' '}
            {t('fitnessCurrentRequirement')}:{' '}
            <strong>{number(progress.daily)} min</strong>
          </p>
          <p>
            {t('fitnessCorrectionPreview')}:{' '}
            <strong>
              {fitnessDaysText(
                progress.overallDays + correctionDelta / progress.daily,
                locale,
              )}{' '}
              {t('fitnessDays')}
            </strong>
          </p>
          <button
            className="secondary"
            disabled={correcting || !!store.pending || !correctionChanges}
            onClick={() => void correctDay()}
          >
            {t('fitnessRecalculateDay')}
          </button>
        </details>
        <details className="fitness-method">
          <summary>{t('fitnessMethod')}</summary>
          <p>{t('fitnessMethodHint')}</p>
          <p>{t('fitnessSyncHint')}</p>
          <p>{t('fitnessFormula')}</p>
          <dl className="fitness-calculation">
            <div>
              <dt>{t('fitnessAllCredits')}</dt>
              <dd>{number(accounting.creditedMinutes)} min</dd>
            </div>
            <div>
              <dt>{t('fitnessAllRequirements')}</dt>
              <dd>{number(accounting.requiredMinutes)} min</dd>
            </div>
            <div>
              <dt>{t('fitnessDailyTotal')}</dt>
              <dd>{number(progress.daily)} min</dd>
            </div>
          </dl>
          <p className="fitness-formula">
            ({number(accounting.creditedMinutes)} −{' '}
            {number(accounting.requiredMinutes)}) / {number(progress.daily)} ={' '}
            {fitnessDaysText(progress.overallDays, locale)} {t('fitnessDays')}
          </p>
        </details>
      </section>
    </section>
  );
}
function MuscleRow({
  group,
  state,
  today,
  days,
  locale,
  t,
  onChange,
  arm,
  feedback,
}: {
  group: MuscleGroup;
  state: FitnessState;
  today: string;
  days: number;
  locale: string;
  t: T;
  onChange: (action: FitnessAction) => void;
  arm: () => void;
  feedback: Feedback | null;
}) {
  const dates = fitnessTrainingDays(state, group, today),
    session = state.activities.find((a) => a.date === today)?.muscles[group];
  const previous = dates.filter((d) => d < today),
    slots = session
      ? [previous.at(-1) ?? today, ...(previous.length ? [today] : [null])]
      : [
          previous.at(-2) ?? previous.at(-1) ?? null,
          previous.length >= 2 ? previous.at(-1)! : null,
        ];
  const last = state.activities
    .filter((a) => a.date <= today && a.muscles[group])
    .at(-1)?.date;
  const age = last ? dayNumber(today) - dayNumber(last) : null;
  const relative =
    age === null
      ? t('fitnessNever')
      : age === 0
        ? t('fitnessToday')
        : age === 1
          ? t('fitnessYesterday')
          : t('fitnessDaysAgo').replace('{n}', String(age));
  const toggle = () =>
    onChange({
      type: 'muscle',
      group,
      date: today,
      done: !session,
      configId: state.configId,
      ...(session ? { sessionId: session.id } : {}),
    });
  return (
    <div
      className="fitness-muscle-row"
      data-group={group}
      role="group"
      aria-label={t(groupKey(group))}
    >
      <div className="fitness-muscle-name">
        <strong>{t(groupKey(group))}</strong>
        <small
          className="subtle"
          title={last ? formatDate(last, locale) : undefined}
        >
          {relative}
        </small>
      </div>
      <div className="fitness-checks" aria-label={t('fitnessFrequency')}>
        {slots.map((date, index) => {
          const isToday = date === today,
            disabled = (!!date && !isToday) || (!date && !!session);
          return (
            <button
              type="button"
              key={index}
              role="checkbox"
              aria-checked={!!date}
              aria-disabled={disabled}
              className={`fitness-check ${isToday ? 'today' : date ? 'previous' : ''}`}
              title={
                date
                  ? `${formatDate(date, locale)} · ${isToday ? t('fitnessRemoveToday') : t('fitnessCheckHistory')}`
                  : t(session ? 'fitnessOnceDaily' : 'fitnessRecordToday')
              }
              aria-label={
                isToday
                  ? t('fitnessRemoveToday')
                  : date
                    ? `${t('fitnessCheckHistory')} ${formatDate(date, locale)}`
                    : t('fitnessRecordToday')
              }
              onPointerDown={arm}
              onClick={() => {
                if (!disabled) toggle();
              }}
            >
              <span
                key={feedback?.group === group ? feedback.id : 'rest'}
                className={
                  feedback?.group === group && isToday
                    ? 'fitness-check-pop'
                    : ''
                }
              >
                {date ? '✓' : ''}
              </span>
            </button>
          );
        })}
        {previous.length >= 2 && !session && (
          <label className="fitness-extra-today" title={t('fitnessAlreadyMet')}>
            <input
              type="checkbox"
              checked={false}
              aria-label={t('fitnessRecordToday')}
              onPointerDown={arm}
              onChange={toggle}
            />
            <small>{t('fitnessToday')}</small>
          </label>
        )}
        <details className="fitness-frequency">
          <summary
            aria-label={`${t('fitnessFrequency')}: ${dates.length}`}
            title={`${t('fitnessFrequency')}: ${dates.length}`}
          >
            …
          </summary>
          <div>
            <p>
              {dates.length} / 2 · {t('fitnessFrequency')}
            </p>
            {dates.length ? (
              dates.map((d) => (
                <time key={d} dateTime={d}>
                  {formatDate(d, locale)}
                </time>
              ))
            ) : (
              <p>{t('fitnessNone')}</p>
            )}
          </div>
        </details>
      </div>
      <span
        className={`fitness-small-days ${days < 0 ? 'negative' : days > 0 ? 'positive' : 'neutral'}`}
      >
        {fitnessDaysText(days, locale)} <small>{t('fitnessDays')}</small>
      </span>
    </div>
  );
}
function FitnessChart({
  state,
  locale,
  t,
}: {
  state: FitnessState;
  locale: string;
  t: T;
}) {
  const id = useId(),
    [windowSize, setWindowSize] = useState(30),
    [back, setBack] = useState(0),
    [selected, setSelected] = useState<string | null>(null);
  const maxStart = Math.max(0, state.days.length - windowSize),
    start = Math.max(0, maxStart - back),
    data = state.days.slice(start, start + windowSize),
    index = Math.max(
      0,
      data.findIndex((d) => d.date === (selected ?? data.at(-1)!.date)),
    ),
    day = data[index]!;
  const width = 900,
    height = 280,
    left = 62,
    right = 65,
    top = 32,
    bottom = 42,
    plotWidth = width - left - right,
    plotHeight = height - top - bottom;
  const credited = data.map((d) => fitnessDayCredits(state, d.date)),
    maxMinutes = Math.max(1, ...credited) * 1.1,
    bound = Math.max(1, ...data.map((d) => Math.abs(d.openingDays))) * 1.1;
  const x = (i: number) => left + ((i + 0.5) * plotWidth) / data.length,
    barWidth = Math.min(26, (plotWidth / data.length) * 0.65),
    minuteY = (v: number) => height - bottom - (v / maxMinutes) * plotHeight,
    daysY = (v: number) => top + ((bound - v) / (bound * 2)) * plotHeight;
  return (
    <section className="fitness-history" aria-label={t('fitnessHistory')}>
      <div className="fitness-chart-heading">
        <h2>{t('fitnessHistory')}</h2>
        <div className="fitness-chart-nav">
          <button
            className="icon-button"
            aria-label={t('fitnessOlder')}
            disabled={start === 0}
            onClick={() => setBack(Math.min(maxStart, back + windowSize))}
          >
            <ChevronLeft size={18} />
          </button>
          <label>
            <span className="sr-only">{t('fitnessWindow')}</span>
            <select
              aria-label={t('fitnessWindow')}
              value={windowSize}
              onChange={(e) => {
                setWindowSize(Number(e.target.value));
                setBack(0);
              }}
            >
              {[30, 90, 365].map((n) => (
                <option key={n} value={n}>
                  {n} {t('fitnessDays')}
                </option>
              ))}
            </select>
          </label>
          <button
            className="icon-button"
            aria-label={t('fitnessNewer')}
            disabled={back === 0}
            onClick={() => setBack(Math.max(0, back - windowSize))}
          >
            <ChevronRight size={18} />
          </button>
        </div>
      </div>
      <div className="fitness-chart-legend">
        <span className="fitness-legend-credit">{t('fitnessCredits')}</span>
        <span className="fitness-legend-opening">{t('fitnessOpening')}</span>
      </div>
      <div className="fitness-chart-scroll">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-labelledby={id}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect(),
              px = ((e.clientX - box.left) / box.width) * width;
            setSelected(
              data[
                Math.max(
                  0,
                  Math.min(
                    data.length - 1,
                    Math.floor(((px - left) / plotWidth) * data.length),
                  ),
                )
              ]!.date,
            );
          }}
        >
          <title id={id}>{t('fitnessHistory')}</title>
          <text x={left} y={15}>
            {t('fitnessCredits')}
          </text>
          <text x={width - right} y={15} textAnchor="end">
            {t('fitnessOpening')}
          </text>
          {[0, maxMinutes / 2, maxMinutes].map((v) => (
            <g key={v}>
              <line
                x1={left}
                x2={width - right}
                y1={minuteY(v)}
                y2={minuteY(v)}
                className="fitness-grid"
              />
              <text x={left - 8} y={minuteY(v) + 4} textAnchor="end">
                {v.toLocaleString(locale, { maximumFractionDigits: 1 })}
              </text>
            </g>
          ))}
          {[-bound, 0, bound].map((v) => (
            <text key={v} x={width - right + 8} y={daysY(v) + 4}>
              {fitnessDaysText(v, locale)}
            </text>
          ))}
          <line
            x1={left}
            x2={width - right}
            y1={daysY(0)}
            y2={daysY(0)}
            className="fitness-chart-zero"
          />
          {data.map((d, i) => (
            <rect
              className="fitness-credit-bar"
              key={d.date}
              data-date={d.date}
              data-minutes={credited[i]}
              x={x(i) - barWidth / 2}
              y={minuteY(credited[i]!)}
              width={barWidth}
              height={height - bottom - minuteY(credited[i]!)}
              rx={2}
            >
              <title>
                {formatDate(d.date, locale)} · {credited[i]} min ·{' '}
                {d.openingDays} {t('fitnessDays')}
              </title>
            </rect>
          ))}
          <path
            className="fitness-opening-line"
            d={data
              .map((d, i) => `${i ? 'L' : 'M'}${x(i)},${daysY(d.openingDays)}`)
              .join(' ')}
          />
          <circle
            cx={x(index)}
            cy={daysY(day.openingDays)}
            r={4}
            className="fitness-opening-point"
          />
          {[
            ...new Set([0, Math.floor((data.length - 1) / 2), data.length - 1]),
          ].map((i) => (
            <text
              key={i}
              x={x(i)}
              y={height - 12}
              textAnchor={
                i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle'
              }
            >
              {formatDate(data[i]!.date, locale)}
            </text>
          ))}
        </svg>
      </div>
      <label className="fitness-inspect">
        <span className="sr-only">{t('fitnessInspect')}</span>
        <input
          type="range"
          aria-label={t('fitnessInspect')}
          min={0}
          max={data.length - 1}
          value={index}
          onChange={(e) => setSelected(data[Number(e.target.value)]!.date)}
        />
      </label>
      <output className="fitness-chart-tooltip" aria-live="polite">
        <time dateTime={day.date}>{formatDate(day.date, locale)}</time>
        <span>
          {t('fitnessCreditedMinutes')}:{' '}
          <strong>
            {fitnessDayCredits(state, day.date).toLocaleString(locale, {
              maximumFractionDigits: 6,
            })}{' '}
            min
          </strong>
        </span>
        <span>
          {t('fitnessOpeningLabel')}:{' '}
          <strong>
            {fitnessDaysText(day.openingDays, locale)} {t('fitnessDays')}
          </strong>
        </span>
        {day.originalOpening && (
          <span>
            {t('fitnessOriginalOpening')}:{' '}
            {fitnessDaysText(day.originalOpening.days, locale)}{' '}
            {t('fitnessDays')}
          </span>
        )}
      </output>
      {maxStart > 0 && (
        <label className="fitness-history-range">
          <span>{t('fitnessRange')}</span>
          <input
            type="range"
            min={0}
            max={maxStart}
            value={start}
            onChange={(e) => setBack(maxStart - Number(e.target.value))}
          />
        </label>
      )}
      <p className="subtle">{t('fitnessCreditHint')}</p>
    </section>
  );
}
