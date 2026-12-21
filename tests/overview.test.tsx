// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { Overview } from '../apps/web/src/Overview';
import { scenarioBuffer } from '../apps/web/src/BufferComparison';
import { translator } from '../apps/web/src/i18n';
import {
  emptyWorkspace,
  examBufferPaces,
  startFitness,
  advanceFitness,
  applyFitnessRequest,
  weightedPace,
} from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const today = '2026-01-16';
const courses = [
  fixtureCourse({
    name: 'Analysis',
    ects: 6,
    examDate: '2026-02-07',
    items: [],
    categories: [],
    materialPlan: { lectures: { total: 10, completed: 7 } },
  }),
  fixtureCourse({
    name: 'Algebra',
    ects: 3,
    examDate: '2026-02-17',
    items: [],
    categories: [],
    materialPlan: { lectures: { total: 10, completed: 4 } },
  }),
];
const t = translator('en');

function renderOverview() {
  return render(
    <Overview
      workspace={{
        ...emptyWorkspace(),
        preferences: { ...emptyWorkspace().preferences, locale: 'en' },
        courses,
      }}
      today={today}
      t={t}
      openCourse={vi.fn()}
      onNewCourse={vi.fn()}
    />,
  );
}

/** The overall pace text the tile should show for a buffer choice. */
function expectedTotal(scenario: Parameters<typeof scenarioBuffer>[0]) {
  const days = weightedPace(
    examBufferPaces(courses, today, scenarioBuffer(scenario)).rows,
  ).days;
  const rounded = Math.round(days! * 10) / 10;
  return rounded === 0
    ? 'On track'
    : `${Math.abs(rounded).toLocaleString('en', { maximumFractionDigits: 1 })} ${
        rounded > 0 ? 'days ahead' : 'days behind'
      }`;
}

it.each([
  {
    minutes: 150,
    elapsedDays: 0,
    expected: '2.9 days ahead',
    tone: 'positive',
  },
  { minutes: 0, elapsedDays: 2, expected: '2 days behind', tone: 'negative' },
  { minutes: 0, elapsedDays: 0, expected: 'On track', tone: 'positive' },
])(
  'shows the overall Fitness balance: $expected',
  ({ minutes, elapsedDays, expected, tone }) => {
    const start = '2026-11-26';
    const state = applyFitnessRequest(
      startFitness(start, 'Europe/Berlin'),
      {
        requestId: crypto.randomUUID(),
        action: { type: 'aerobic', date: start, minutes, previous: 0 },
      },
      start,
    ).state;
    render(
      <Overview
        workspace={{
          ...emptyWorkspace(),
          preferences: { ...emptyWorkspace().preferences, locale: 'en' },
        }}
        today={start}
        t={t}
        openCourse={vi.fn()}
        onNewCourse={vi.fn()}
        fitness={{
          state: advanceFitness(state, elapsedDays ? '2026-11-28' : start),
          error: '',
        }}
      />,
    );
    const fitness = screen.getByRole('region', { name: 'Fitness' });
    expect(fitness.querySelector('.pace-value')).toHaveTextContent(expected);
    expect(fitness.querySelector('.pace-value')).toHaveClass(tone);
    expect(
      within(fitness).getByRole('link', { name: 'Fitness' }),
    ).toHaveAttribute('href', '#fitness');
  },
);

it('shows courses and fitness as matching summary tiles without a course list', () => {
  const view = render(
    <Overview
      workspace={{
        ...emptyWorkspace(),
        preferences: { ...emptyWorkspace().preferences, locale: 'en' },
        courses,
      }}
      today={today}
      t={t}
      openCourse={vi.fn()}
      onNewCourse={vi.fn()}
      fitness={{ state: null, error: '' }}
    />,
  );
  const tiles = view.container.querySelectorAll('.overview-tile');
  expect(tiles).toHaveLength(2);
  const total = screen.getByRole('region', {
    name: 'Your overall pace · weighted by ECTS',
  });
  expect(total).toHaveTextContent('9 ECTS · 2/2 Your courses');
  expect(total.querySelector('.pace-value')).toHaveTextContent(
    expectedTotal({ option: 'week-each', customDays: 7 }),
  );
  expect(view.container.querySelector('.course-row, .course-list')).toBeNull();
  expect(screen.queryByText('Analysis')).toBeNull();
  // The buffer choice is folded away behind one Edit button.
  expect(
    screen.queryByRole('combobox', { name: 'Compare buffers' }),
  ).toBeNull();
});

it('recalculates the total for buffer choices behind Edit and restores the last one', () => {
  const view = renderOverview();
  const edit = screen.getByRole('button', { name: 'Edit' });
  expect(edit).toHaveAttribute('aria-expanded', 'false');
  fireEvent.click(edit);
  expect(edit).toHaveAttribute('aria-expanded', 'true');
  const total = () =>
    screen
      .getByRole('region', { name: 'Your overall pace · weighted by ECTS' })
      .querySelector('.pace-value');
  const select = screen.getByRole('combobox', { name: 'Compare buffers' });
  expect(select).toHaveValue('week-each');
  fireEvent.change(select, { target: { value: 'week-first' } });
  expect(total()).toHaveTextContent(
    expectedTotal({ option: 'week-first', customDays: 7 }),
  );
  fireEvent.change(select, { target: { value: 'days-each' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Buffer days' }), {
    target: { value: '14' },
  });
  expect(total()).toHaveTextContent(
    expectedTotal({ option: 'days-each', customDays: 14 }),
  );
  view.unmount();
  renderOverview();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByRole('combobox', { name: 'Compare buffers' })).toHaveValue(
    'days-each',
  );
  expect(screen.getByRole('spinbutton', { name: 'Buffer days' })).toHaveValue(
    14,
  );
});

it('keeps the last valid calculation for invalid input and resets drafts on blur', () => {
  renderOverview();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: 'days-each' },
  });
  const input = screen.getByRole('spinbutton', { name: 'Buffer days' });
  for (const value of ['', '-1', '731', '2.5']) {
    fireEvent.change(input, { target: { value } });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a whole number between 0 and 730.',
    );
    fireEvent.blur(input);
    expect(input).toHaveValue(7);
  }
});

it('falls back safely when the saved comparison is invalid', () => {
  localStorage.setItem(
    'back-on-track:overview-buffer:v1',
    JSON.stringify({ option: 'days-first', customDays: -1 }),
  );
  renderOverview();
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
  expect(screen.getByRole('combobox')).toHaveValue('week-each');
});
