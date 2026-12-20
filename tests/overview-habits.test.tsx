// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import '@testing-library/jest-dom/vitest';
import { OverviewHabits } from '../apps/web/src/OverviewHabits';
import { translator } from '../apps/web/src/i18n';
import {
  emptyHabits,
  applyHabitAction,
  type Habit,
} from '../packages/domain/src/index';
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const today = '2026-11-22';
const habit = (name: string, fields: Partial<Habit> = {}): Habit => ({
  id: crypto.randomUUID(),
  name,
  color: 'sage',
  startDate: '2026-11-01',
  completedDays: [],
  ...fields,
});
const props = (
  fields: Partial<ComponentProps<typeof OverviewHabits>> = {},
): ComponentProps<typeof OverviewHabits> => ({
  snapshot: emptyHabits(),
  today,
  behind: false,
  ready: true,
  onComplete: () => {},
  t: translator('en'),
  ...fields,
});

it('shows only started, unfinished and unfrozen habits, with a link to manage them', () => {
  render(
    <OverviewHabits
      {...props({
        behind: true,
        snapshot: {
          ...emptyHabits(),
          habits: [
            habit('Read'),
            habit('Already done', { completedDays: [today] }),
            habit('Optional', { hideWhenBehind: true }),
            habit('Starts tomorrow', { startDate: '2026-11-23' }),
            habit('Automatically frozen', { autoFrozenDays: [today] }),
          ],
        },
      })}
    />,
  );
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(screen.getByRole('listitem')).toHaveTextContent('Read');
  expect(screen.getByRole('link', { name: 'All habits' })).toHaveAttribute(
    'href',
    '#habits',
  );
});

it('returns optional habits when on track and omits the section on vacation, while loading or with nothing due', () => {
  const snapshot = {
    ...emptyHabits(),
    habits: [habit('Optional', { hideWhenBehind: true })],
  };
  const view = render(
    <OverviewHabits {...props({ snapshot, behind: true })} />,
  );
  expect(screen.queryByRole('list')).not.toBeInTheDocument();
  view.rerender(<OverviewHabits {...props({ snapshot })} />);
  expect(screen.getByRole('listitem')).toHaveTextContent('Optional');
  view.rerender(
    <OverviewHabits
      {...props({ snapshot: { ...snapshot, vacationDays: [today] } })}
    />,
  );
  expect(screen.queryByRole('list')).not.toBeInTheDocument();
  view.rerender(<OverviewHabits {...props({ snapshot, ready: false })} />);
  expect(screen.queryByRole('list')).not.toBeInTheDocument();
  view.rerender(<OverviewHabits {...props()} />);
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
});

it('briefly confirms each completion before removing it, including the last habit', () => {
  vi.useFakeTimers();
  function Harness() {
    const [snapshot, setSnapshot] = useState({
      ...emptyHabits(),
      habits: [habit('Read'), habit('Walk')],
    });
    return (
      <OverviewHabits
        {...props({
          snapshot,
          onComplete: (habitId) =>
            setSnapshot((current) =>
              applyHabitAction(
                current,
                { type: 'completion', habitId, date: today, done: true },
                today,
              ),
            ),
        })}
      />
    );
  }
  render(<Harness />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Mark today complete: Read' }),
  );
  expect(screen.getAllByRole('listitem')).toHaveLength(2);
  expect(
    screen.getByRole('button', { name: 'Done today: Read' }),
  ).toBeDisabled();
  expect(screen.getByRole('heading')).toHaveTextContent(
    'Unfinished habits today 1',
  );
  act(() => vi.advanceTimersByTime(350));
  fireEvent.click(
    screen.getByRole('button', { name: 'Mark today complete: Walk' }),
  );
  expect(
    screen.getByRole('button', { name: 'Done today: Walk' }),
  ).toBeDisabled();
  expect(screen.getByRole('heading')).toHaveTextContent(
    'Unfinished habits today 0',
  );
  act(() => vi.advanceTimersByTime(650));
  expect(screen.getAllByRole('listitem')).toHaveLength(1);
  expect(
    within(screen.getByRole('list')).queryByText('Read'),
  ).not.toBeInTheDocument();
  expect(screen.getByRole('listitem')).toHaveTextContent('Walk');
  act(() => vi.advanceTimersByTime(350));
  expect(screen.queryByRole('region')).not.toBeInTheDocument();
});

it('keeps the habit actionable without success feedback when saving fails', () => {
  const read = habit('Read');
  const onComplete = vi.fn();
  const fields = props({
    snapshot: { ...emptyHabits(), habits: [read] },
    onComplete,
  });
  const view = render(<OverviewHabits {...fields} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Mark today complete: Read' }),
  );
  expect(onComplete).toHaveBeenCalledExactlyOnceWith(read.id);
  expect(
    screen.queryByRole('button', { name: 'Done today: Read' }),
  ).not.toBeInTheDocument();
  view.rerender(<OverviewHabits {...fields} error="Could not save" />);
  expect(screen.getByRole('alert')).toHaveTextContent('Could not save');
  expect(
    screen.getByRole('button', { name: 'Mark today complete: Read' }),
  ).toBeEnabled();
});
