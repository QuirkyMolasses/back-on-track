import { useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  addDays,
  habitMonthDays,
  type Habit,
} from '../../../packages/domain/src/index';
import { Field, formData, formatDate, str, type T } from './ui';

function moveMonth(month: string, offset: number) {
  const date = new Date(`${month.slice(0, 7)}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 10);
}
/** Days off chosen one by one on a calendar, or as a range. */
export function DaysPicker({
  selected,
  month,
  onMonth,
  today,
  locale,
  ready,
  calendarLabel,
  dayLabel,
  selectedLabel,
  addLabel,
  removeLabel,
  marks,
  t,
  onChange,
}: {
  selected: Set<string>;
  month: string;
  onMonth: (month: string) => void;
  today: string;
  locale: string;
  ready: boolean;
  calendarLabel: string;
  dayLabel: string;
  selectedLabel: string;
  addLabel: string;
  removeLabel: string;
  marks?: Map<string, string>;
  t: T;
  onChange: (start: string, end: string, add: boolean) => void;
}) {
  const [rangeError, setRangeError] = useState('');
  return (
    <>
      <MonthNavigation
        month={month}
        today={today}
        locale={locale}
        onChange={onMonth}
        t={t}
      />
      <DayCalendar
        month={month}
        today={today}
        locale={locale}
        label={calendarLabel}
        dayLabel={dayLabel}
        selected={selected}
        selectedLabel={selectedLabel}
        marks={marks}
        ready={ready}
        onDay={(date) => onChange(date, date, !selected.has(date))}
      />
      <details className="habit-vacation-range">
        <summary>{t('habitVacationRange')}</summary>
        <form
          onSubmit={(event) => {
            const data = formData(event);
            const start = str(data, 'start'),
              end = str(data, 'end');
            if (
              start > end ||
              Date.parse(end) - Date.parse(start) > 3660 * 86400000
            ) {
              setRangeError(t('habitRangeInvalid'));
              return;
            }
            setRangeError('');
            onChange(start, end, str(data, 'mode') === 'add');
          }}
        >
          <fieldset disabled={!ready}>
            <Field label={t('habitVacationFrom')}>
              <input
                type="date"
                name="start"
                min="1900-01-01"
                required
                defaultValue={today}
              />
            </Field>
            <Field label={t('habitVacationUntil')}>
              <input
                type="date"
                name="end"
                min="1900-01-01"
                required
                defaultValue={today}
              />
            </Field>
            <Field label={t('habitVacationAction')}>
              <select name="mode">
                <option value="add">{addLabel}</option>
                <option value="remove">{removeLabel}</option>
              </select>
            </Field>
            <button className="secondary">{t('habitVacationApply')}</button>
          </fieldset>
        </form>
        {rangeError && (
          <p className="negative" role="alert">
            {rangeError}
          </p>
        )}
      </details>
    </>
  );
}

export function MonthNavigation({
  month,
  today,
  locale,
  onChange,
  t,
}: {
  month: string;
  today: string;
  locale: string;
  onChange: (month: string) => void;
  t: T;
}) {
  const title = new Intl.DateTimeFormat(locale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${month}T12:00:00Z`));
  return (
    <div className="habits-month-nav">
      <button
        className="icon-button"
        aria-label={t('habitsPreviousMonth')}
        disabled={month <= '1900-01-01'}
        onClick={() => onChange(moveMonth(month, -1))}
      >
        <ChevronLeft size={18} />
      </button>
      <h3 aria-live="polite">
        <button
          className="text-button"
          title={t('habitsThisMonth')}
          onClick={() => onChange(today.slice(0, 7) + '-01')}
        >
          {title}
        </button>
      </h3>
      <button
        className="icon-button"
        aria-label={t('habitsNextMonth')}
        disabled={month >= '9999-12-01'}
        onClick={() => onChange(moveMonth(month, 1))}
      >
        <ChevronRight size={18} />
      </button>
    </div>
  );
}

export function DayCalendar({
  month,
  today,
  locale,
  label,
  dayLabel,
  selected,
  selectedLabel,
  marks,
  habit,
  ready,
  onDay,
}: {
  month: string;
  today: string;
  locale: string;
  label: string;
  dayLabel: string;
  /** Days off: vacation, frozen or free. */
  selected: Set<string>;
  selectedLabel: string;
  /** What else lies on a day, such as an exam. */
  marks?: Map<string, string>;
  /** With a habit its days are ticked instead, days off stay as they are. */
  habit?: Habit;
  ready: boolean;
  onDay: (date: string) => void;
}) {
  const completed = new Set(habit?.completedDays ?? []);
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      timeZone: 'UTC',
    }).format(new Date(`${addDays('2026-01-05', i)}T12:00:00Z`)),
  );
  const about = (date: string) =>
    [
      formatDate(date, locale),
      ...(selected.has(date) ? [selectedLabel] : []),
      ...(marks?.has(date) ? [marks.get(date)] : []),
    ].join(' · ');
  return (
    <div
      className={`habit-calendar${!habit ? ' vacation-calendar' : ''}`}
      role="group"
      aria-label={label}
    >
      {weekdays.map((day, i) => (
        <span className="habit-weekday" key={i}>
          {day}
        </span>
      ))}
      {habitMonthDays(month).map((date, i) =>
        date === null ? (
          <span key={`blank-${i}`} aria-hidden="true" />
        ) : (
          <button
            key={date}
            type="button"
            className={`habit-day${selected.has(date) ? ' is-vacation' : ''}${completed.has(date) ? ' is-done' : ''}${date === today ? ' is-today' : ''}${date > today ? ' is-future' : ''}${marks?.has(date) ? ' is-marked' : ''}`}
            aria-label={`${dayLabel}: ${about(date)}`}
            aria-pressed={habit ? completed.has(date) : selected.has(date)}
            aria-current={date === today ? 'date' : undefined}
            disabled={
              !ready ||
              (!!habit &&
                (date > today || date < habit.startDate || selected.has(date)))
            }
            onClick={() => onDay(date)}
            title={about(date)}
            data-date={date}
          >
            {date.slice(-2).replace(/^0/, '')}
          </button>
        ),
      )}
    </div>
  );
}
