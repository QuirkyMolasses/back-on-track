import { useState, type CSSProperties } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  addDays,
  habitColors,
  habitMonthDays,
  habitStreak,
  habitFrozenDays,
  type Habit,
} from '../../../packages/domain/src/index';
import type { useHabits } from './useHabits';
import {
  Modal,
  Field,
  formData,
  str,
  formatDate,
  type T,
  type Confirm,
} from './ui';

const colors = {
  sage: '#477e70',
  blue: '#537aab',
  amber: '#b58339',
  rose: '#b56377',
  violet: '#8a6bb1',
  teal: '#408f98',
};
function moveMonth(month: string, offset: number) {
  const date = new Date(`${month.slice(0, 7)}-01T12:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 10);
}
export function HabitsPage({
  today,
  locale,
  account,
  t,
  confirm,
  store,
  behind,
}: {
  today: string;
  locale: string;
  account?: string;
  t: T;
  confirm: Confirm;
  store: ReturnType<typeof useHabits>;
  behind: boolean;
}) {
  const [month, setMonth] = useState(today.slice(0, 7) + '-01');
  const [editor, setEditor] = useState<Habit | 'new' | null>(null);
  const [rangeError, setRangeError] = useState('');
  const [hoveredHabit, setHoveredHabit] = useState<string | null>(null);
  const [expandedHabit, setExpandedHabit] = useState<string | null>(null);
  const [focusedHabit, setFocusedHabit] = useState<string | null>(null);
  const [vacationOpen, setVacationOpen] = useState(false);
  const { habits, vacationDays } = store.snapshot;
  const vacation = new Set(vacationDays);
  const frozenToday = vacation.has(today);
  const monthDays = habitMonthDays(month);
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      timeZone: 'UTC',
    }).format(new Date(`${addDays('2026-01-05', i)}T12:00:00Z`)),
  );
  const title = new Intl.DateTimeFormat(locale, {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${month}T12:00:00Z`));
  const stats = habits.map((habit) => ({
    habit,
    streak: habitStreak(habit, vacationDays, today, behind),
    frozenDays: new Set(habitFrozenDays(habit, vacationDays, today, behind)),
    hidden: !!habit.hideWhenBehind && behind,
  }));
  const completedToday = frozenToday
    ? 0
    : habits.filter(
        (habit) =>
          habit.startDate <= today &&
          habit.completedDays.includes(today) &&
          !(habit.hideWhenBehind && behind),
      ).length;
  const dueToday = frozenToday
    ? 0
    : habits.filter(
        (habit) =>
          habit.startDate <= today && !(habit.hideWhenBehind && behind),
      ).length;
  const nextVacations = vacationDays.filter((date) => date >= today).length;
  const renderHabit = ({
    habit,
    streak,
    frozenDays,
  }: (typeof stats)[number]) => {
    const expanded =
      hoveredHabit === habit.id ||
      expandedHabit === habit.id ||
      focusedHabit === habit.id;
    return (
      <article
        className="panel habit-card"
        key={habit.id}
        style={{ '--habit-color': colors[habit.color] } as CSSProperties}
        aria-labelledby={`habit-${habit.id}`}
        onPointerEnter={(event) => {
          if (event.pointerType !== 'touch') setHoveredHabit(habit.id);
        }}
        onPointerLeave={() => setHoveredHabit(null)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !expanded) return;
          event.stopPropagation();
          setHoveredHabit(null);
          setExpandedHabit(null);
          setFocusedHabit(null);
          event.currentTarget
            .querySelector<HTMLButtonElement>('.habit-expand')
            ?.focus();
        }}
      >
        <div className="habit-card-heading">
          <h2 id={`habit-${habit.id}`}>
            <button
              className="habit-expand"
              aria-expanded={expanded}
              aria-controls={`habit-details-${habit.id}`}
              onClick={() => {
                setExpandedHabit(expanded ? null : habit.id);
                setHoveredHabit(null);
                setFocusedHabit(null);
              }}
            >
              <span>{habit.name}</span>
              <ChevronDown
                size={15}
                className={expanded ? 'is-expanded' : ''}
              />
            </button>
          </h2>
        </div>
        <div className="habit-card-summary">
          <p className="habit-current-streak">
            <span>{t('habitCurrentStreak')}</span>
            <strong>
              {streak.current} {t('habitDays')}
            </strong>
          </p>
          <button
            type="button"
            className={`habit-today ${habit.completedDays.includes(today) && !streak.frozen ? 'is-done' : ''}`}
            disabled={!store.ready || streak.frozen || habit.startDate > today}
            aria-pressed={habit.completedDays.includes(today)}
            onClick={() =>
              void store.change({
                type: 'completion',
                habitId: habit.id,
                date: today,
                done: !habit.completedDays.includes(today),
              })
            }
          >
            {t(
              streak.frozen
                ? 'habitFrozen'
                : habit.completedDays.includes(today)
                  ? 'habitDoneToday'
                  : 'habitMarkToday',
            )}
          </button>
        </div>
        <div
          className="habit-details"
          id={`habit-details-${habit.id}`}
          hidden={!expanded}
          onFocus={() => setFocusedHabit(habit.id)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              setFocusedHabit(null);
          }}
        >
          <HabitMonthNavigation
            month={month}
            title={title}
            today={today}
            onChange={setMonth}
            t={t}
          />
          <HabitCalendar
            days={monthDays}
            weekdays={weekdays}
            today={today}
            locale={locale}
            vacation={frozenDays}
            habit={habit}
            ready={store.ready}
            t={t}
            onDay={(date) =>
              void store.change({
                type: 'completion',
                habitId: habit.id,
                date,
                done: !habit.completedDays.includes(date),
              })
            }
          />
          <div className="habit-details-footer">
            <p className="habit-total">
              {t('habitBestStreak')}: <strong>{streak.best}</strong>{' '}
              {t('habitDays')}
              <br />
              <strong>{streak.total}</strong> {t('habitTotalDays')}
            </p>
            <div className="row-actions">
              <button
                className="text-button"
                aria-label={`${t('habitEdit')}: ${habit.name}`}
                onClick={() => setEditor(habit)}
                disabled={!store.ready}
              >
                {t('edit')}
              </button>
              <button
                className="text-button"
                aria-label={`${t('delete')}: ${habit.name}`}
                disabled={!store.ready}
                onClick={() =>
                  confirm(
                    t('habitDeleteConfirm').replace('{name}', habit.name),
                    () =>
                      void store.change({
                        type: 'delete',
                        habitId: habit.id,
                      }),
                  )
                }
              >
                {t('delete')}
              </button>
            </div>
          </div>
        </div>
      </article>
    );
  };
  return (
    <>
      <div className="page-heading">
        <h1>{t('habits')}</h1>
        <button
          className="primary"
          disabled={!store.ready || habits.length >= 100}
          onClick={() => setEditor('new')}
        >
          {t('habitAdd')}
        </button>
      </div>
      {store.error && (
        <div className="alert error" role="alert">
          <span>{store.error}</span>
          <p>{t('habitsRetained')}</p>
          <button className="secondary" onClick={() => void store.refresh()}>
            {t('habitsRetry')}
          </button>
          {store.failedRequest && (
            <button
              className="secondary"
              onClick={() => void store.discardRejected()}
            >
              {t('habitsDiscard')}
            </button>
          )}
        </div>
      )}
      <div className="habits-toolbar">
        {!!habits.length && (
          <span className="habits-today-summary" aria-live="polite">
            {frozenToday
              ? t('habitsFrozenToday')
              : `${completedToday}/${dueToday} ${t('habitsDoneToday')}`}
          </span>
        )}
        <button
          className="text-button"
          aria-expanded={vacationOpen}
          aria-controls="habit-vacation-panel"
          onClick={() => setVacationOpen(!vacationOpen)}
        >
          {t('habitVacationTitle')}
          <ChevronDown
            size={14}
            className={vacationOpen ? 'is-expanded' : ''}
          />
        </button>
        <small className="muted" role="status">
          {t(
            !account
              ? 'habitsLocalSaved'
              : store.loading && !store.ready
                ? 'habitsConnecting'
                : store.pending
                  ? 'habitsPending'
                  : 'habitsCloudSaved',
          )}
        </small>
      </div>
      <div className="habits-layout">
        <aside
          className="panel habit-vacation"
          aria-label={t('habitVacationTitle')}
          id="habit-vacation-panel"
          hidden={!vacationOpen}
        >
          <h2>{t('habitVacationTitle')}</h2>
          <p className="subtle">{t('habitVacationHint')}</p>
          <HabitMonthNavigation
            month={month}
            title={title}
            today={today}
            onChange={setMonth}
            t={t}
          />
          <HabitCalendar
            days={monthDays}
            weekdays={weekdays}
            today={today}
            locale={locale}
            vacation={vacation}
            ready={store.ready}
            t={t}
            onDay={(date) =>
              void store.change({
                type: 'vacation',
                start: date,
                end: date,
                vacation: !vacation.has(date),
              })
            }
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
                void store.change({
                  type: 'vacation',
                  start,
                  end,
                  vacation: str(data, 'mode') === 'add',
                });
              }}
            >
              <fieldset disabled={!store.ready}>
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
                    <option value="add">{t('habitVacationAdd')}</option>
                    <option value="remove">{t('habitVacationRemove')}</option>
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
          <p className="subtle">
            {nextVacations} {t('habitUpcomingVacations')}
          </p>
          <p className="subtle">{t('habitFreezeRule')}</p>
        </aside>
        <section className="habit-card-grid" aria-label={t('habits')}>
          {!habits.length && (
            <div className="panel habits-empty">
              <h2>{t('habitsEmpty')}</h2>
              <p>{t('habitsEmptyHint')}</p>
            </div>
          )}
          {stats.filter(({ hidden }) => !hidden).map(renderHabit)}
        </section>
        {stats.some(({ hidden }) => hidden) && (
          <details className="habits-hidden">
            <summary>
              {stats.filter(({ hidden }) => hidden).length}{' '}
              {t('habitsHiddenBehind')}
            </summary>
            <p className="subtle">{t('habitsHiddenBehindHint')}</p>
            <section
              className="habit-card-grid"
              aria-label={t('habitsHiddenBehind')}
            >
              {stats.filter(({ hidden }) => hidden).map(renderHabit)}
            </section>
          </details>
        )}
      </div>
      {editor && (
        <Modal
          title={t(editor === 'new' ? 'habitAdd' : 'habitEdit')}
          onClose={() => setEditor(null)}
        >
          <form
            onSubmit={(event) => {
              const data = formData(event);
              const name = str(data, 'name').trim(),
                startDate = str(data, 'startDate'),
                color = str(data, 'color') as Habit['color'];
              const hideWhenBehind = data.get('hideWhenBehind') === 'on';
              if (!name) return;
              if (editor === 'new')
                void store.change({
                  type: 'create',
                  habit: {
                    id: crypto.randomUUID(),
                    name,
                    color,
                    startDate,
                    hideWhenBehind,
                  },
                });
              else {
                const fields: Partial<
                  Pick<Habit, 'name' | 'color' | 'startDate' | 'hideWhenBehind'>
                > = {};
                if (name !== editor.name) fields.name = name;
                if (color !== editor.color) fields.color = color;
                if (startDate !== editor.startDate)
                  fields.startDate = startDate;
                if (hideWhenBehind !== !!editor.hideWhenBehind)
                  fields.hideWhenBehind = hideWhenBehind;
                void store.change({ type: 'edit', habitId: editor.id, fields });
              }
              setEditor(null);
            }}
          >
            <Field label={t('habitName')}>
              <input
                name="name"
                required
                maxLength={200}
                autoFocus
                defaultValue={editor === 'new' ? '' : editor.name}
              />
            </Field>
            <Field label={t('habitColor')}>
              <select
                name="color"
                defaultValue={
                  editor === 'new'
                    ? habitColors[habits.length % habitColors.length]
                    : editor.color
                }
              >
                {habitColors.map((color) => (
                  <option key={color} value={color}>
                    {t(`habitColor_${color}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('habitStartDate')}>
              <input
                name="startDate"
                type="date"
                required
                min="1900-01-01"
                max={today}
                defaultValue={editor === 'new' ? today : editor.startDate}
              />
            </Field>
            <label className="checkbox-label">
              <input
                type="checkbox"
                name="hideWhenBehind"
                defaultChecked={editor !== 'new' && !!editor.hideWhenBehind}
              />
              {t('habitHideWhenBehind')}
            </label>
            <p className="subtle">{t('habitHideWhenBehindHint')}</p>
            <div className="modal-actions">
              <button className="primary">{t('save')}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

function HabitMonthNavigation({
  month,
  title,
  today,
  onChange,
  t,
}: {
  month: string;
  title: string;
  today: string;
  onChange: (month: string) => void;
  t: T;
}) {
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

function HabitCalendar({
  days,
  weekdays,
  today,
  locale,
  vacation,
  habit,
  ready,
  t,
  onDay,
}: {
  days: (string | null)[];
  weekdays: string[];
  today: string;
  locale: string;
  vacation: Set<string>;
  habit?: Habit;
  ready: boolean;
  t: T;
  onDay: (date: string) => void;
}) {
  const completed = new Set(habit?.completedDays ?? []);
  return (
    <div
      className={`habit-calendar${!habit ? ' vacation-calendar' : ''}`}
      role="group"
      aria-label={
        habit
          ? `${habit.name}: ${t('habitCalendar')}`
          : t('habitVacationCalendar')
      }
    >
      {weekdays.map((day, i) => (
        <span className="habit-weekday" key={i}>
          {day}
        </span>
      ))}
      {days.map((date, i) =>
        date === null ? (
          <span key={`blank-${i}`} aria-hidden="true" />
        ) : (
          <button
            key={date}
            type="button"
            className={`habit-day${vacation.has(date) ? ' is-vacation' : ''}${completed.has(date) ? ' is-done' : ''}${date === today ? ' is-today' : ''}${date > today ? ' is-future' : ''}`}
            aria-label={`${habit ? habit.name + ': ' : t('habitVacationDay') + ': '}${formatDate(date, locale)}${vacation.has(date) ? ` · ${t('habitFrozen')}` : ''}`}
            aria-pressed={habit ? completed.has(date) : vacation.has(date)}
            aria-current={date === today ? 'date' : undefined}
            disabled={
              !ready ||
              (!!habit &&
                (date > today || date < habit.startDate || vacation.has(date)))
            }
            onClick={() => onDay(date)}
            title={`${formatDate(date, locale)}${vacation.has(date) ? ` · ${t('habitFrozen')}` : ''}`}
            data-date={date}
          >
            {date.slice(-2).replace(/^0/, '')}
          </button>
        ),
      )}
    </div>
  );
}
