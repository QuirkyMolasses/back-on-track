import { useState, type CSSProperties } from 'react';
import { ChevronDown } from 'lucide-react';
import {
  habitColors,
  habitStreak,
  habitFrozenDays,
  type Habit,
} from '../../../packages/domain/src/index';
import { DayCalendar, DaysPicker, MonthNavigation } from './DaysPicker';
import type { useHabits } from './useHabits';
import { Modal, Field, formData, str, type T, type Confirm } from './ui';

const colors = {
  sage: '#477e70',
  blue: '#537aab',
  amber: '#b58339',
  rose: '#b56377',
  violet: '#8a6bb1',
  teal: '#408f98',
};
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
  const [hoveredHabit, setHoveredHabit] = useState<string | null>(null);
  const [expandedHabit, setExpandedHabit] = useState<string | null>(null);
  const [focusedHabit, setFocusedHabit] = useState<string | null>(null);
  const [vacationOpen, setVacationOpen] = useState(false);
  const { habits, vacationDays } = store.snapshot;
  const vacation = new Set(vacationDays);
  const frozenToday = vacation.has(today);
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
          <MonthNavigation
            month={month}
            today={today}
            locale={locale}
            onChange={setMonth}
            t={t}
          />
          <DayCalendar
            month={month}
            today={today}
            locale={locale}
            label={`${habit.name}: ${t('habitCalendar')}`}
            dayLabel={habit.name}
            selected={frozenDays}
            selectedLabel={t('habitFrozen')}
            habit={habit}
            ready={store.ready}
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
          <DaysPicker
            selected={vacation}
            month={month}
            onMonth={setMonth}
            today={today}
            locale={locale}
            ready={store.ready}
            calendarLabel={t('habitVacationCalendar')}
            dayLabel={t('habitVacationDay')}
            selectedLabel={t('habitFrozen')}
            addLabel={t('habitVacationAdd')}
            removeLabel={t('habitVacationRemove')}
            t={t}
            onChange={(start, end, vacation) =>
              void store.change({ type: 'vacation', start, end, vacation })
            }
          />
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
