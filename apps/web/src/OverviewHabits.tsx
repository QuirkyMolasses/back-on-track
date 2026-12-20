import { useCallback, useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import {
  habitFrozenDays,
  type HabitsSnapshot,
} from '../../../packages/domain/src/index';
import type { T } from './ui';

export function OverviewHabits({
  snapshot,
  today,
  behind,
  ready,
  error,
  onComplete,
  t,
}: {
  snapshot: HabitsSnapshot;
  today: string;
  behind: boolean;
  ready: boolean;
  error?: string;
  onComplete: (id: string) => void;
  t: T;
}) {
  const [completing, setCompleting] = useState<string[]>([]);
  const dismissCompletion = useCallback((key: string) => {
    setCompleting((current) => current.filter((item) => item !== key));
  }, []);
  const unfinished = snapshot.habits.filter(
    (habit) =>
      habit.startDate <= today &&
      !habit.completedDays.includes(today) &&
      !habitFrozenDays(habit, snapshot.vacationDays, today, behind).includes(
        today,
      ),
  );
  const visible = snapshot.habits.filter(
    (habit) =>
      unfinished.includes(habit) ||
      (completing.includes(`${today}:${habit.id}`) &&
        habit.completedDays.includes(today)),
  );
  if (!ready || !visible.length) return null;
  return (
    <section
      className="overview-habits"
      aria-labelledby="overview-habits-title"
    >
      <div className="section-heading">
        <h2 id="overview-habits-title">
          {t('overviewHabits')}{' '}
          <span className="count">{unfinished.length}</span>
        </h2>
        <a href="#habits">{t('overviewAllHabits')}</a>
      </div>
      {error && (
        <p className="negative" role="alert">
          {error}
        </p>
      )}
      <ul className="overview-habit-list">
        {visible.map((habit) => {
          const key = `${today}:${habit.id}`;
          return (
            <OverviewHabitRow
              key={key}
              completionKey={key}
              name={habit.name}
              completed={habit.completedDays.includes(today)}
              onComplete={() => {
                setCompleting((current) =>
                  current.includes(key) ? current : [...current, key],
                );
                onComplete(habit.id);
              }}
              onDismiss={dismissCompletion}
              t={t}
            />
          );
        })}
      </ul>
    </section>
  );
}

function OverviewHabitRow({
  completionKey,
  name,
  completed,
  onComplete,
  onDismiss,
  t,
}: {
  completionKey: string;
  name: string;
  completed: boolean;
  onComplete: () => void;
  onDismiss: (key: string) => void;
  t: T;
}) {
  useEffect(() => {
    if (!completed) return;
    // Keep confirmation visible even when CSS animations are disabled.
    const timer = window.setTimeout(() => onDismiss(completionKey), 1000);
    return () => window.clearTimeout(timer);
  }, [completed, completionKey, onDismiss]);

  const label = t(completed ? 'habitDoneToday' : 'habitMarkToday');
  return (
    <li className={completed ? 'is-completing' : undefined}>
      <div className="overview-habit-clip">
        <div className="overview-habit-row">
          <span>{name}</span>
          <button
            type="button"
            className="secondary"
            aria-label={`${label}: ${name}`}
            disabled={completed}
            onClick={onComplete}
          >
            {completed && (
              <span className="overview-habit-check" aria-hidden="true">
                <Check size={14} />
              </span>
            )}
            <span role="status" aria-atomic="true">
              {completed && <span className="sr-only">{name}: </span>}
              {label}
            </span>
          </button>
        </div>
      </div>
    </li>
  );
}
