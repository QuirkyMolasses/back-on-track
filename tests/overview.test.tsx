// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import '@testing-library/jest-dom/vitest';
import { Overview } from '../apps/web/src/Overview';
import { translator } from '../apps/web/src/i18n';
import {
  emptyWorkspace,
  startFitness,
  advanceFitness,
  applyFitnessRequest,
  type Course,
} from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function renderOverview() {
  return render(
    <Overview
      workspace={{
        ...emptyWorkspace(),
        preferences: { ...emptyWorkspace().preferences, locale: 'en' },
        courses: [
          fixtureCourse({ name: 'Analysis', examDate: '2026-02-07' }),
          fixtureCourse({ name: 'Algebra', examDate: '2026-02-17' }),
        ],
      }}
      today="2026-01-16"
      t={translator('en')}
      openCourse={vi.fn()}
      onNewCourse={vi.fn()}
      updateCourse={vi.fn()}
    />,
  );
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
        t={translator('en')}
        openCourse={vi.fn()}
        onNewCourse={vi.fn()}
        updateCourse={vi.fn()}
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

it('recalculates all four buffer choices and restores the last comparison', () => {
  const view = renderOverview();
  const select = screen.getByRole('combobox', { name: 'Compare buffers' });
  expect(select).toHaveValue('week-each');
  expect(
    screen.getByText('9', { selector: '.pace-value strong' }),
  ).toBeInTheDocument();
  fireEvent.change(select, { target: { value: 'week-first' } });
  expect(
    screen.getAllByText('3', { selector: '.pace-value strong' }),
  ).toHaveLength(2);
  fireEvent.change(select, { target: { value: 'days-each' } });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Buffer days' }), {
    target: { value: '14' },
  });
  expect(
    screen.getByText('1.2', { selector: '.pace-value.negative strong' }),
  ).toBeInTheDocument();
  expect(
    screen.getByText('4.8', { selector: '.pace-value.positive strong' }),
  ).toBeInTheDocument();
  fireEvent.change(select, { target: { value: 'days-first' } });
  expect(
    screen.getAllByText('1.2', { selector: '.pace-value.negative strong' }),
  ).toHaveLength(2);
  expect(view.container.querySelector('.stats-grid')).toBeNull();
  expect(view.container.querySelector('.overall-pace')).toBeNull();
  expect(view.container.querySelector('.import-banner')).toBeNull();
  view.unmount();
  renderOverview();
  expect(screen.getByRole('combobox', { name: 'Compare buffers' })).toHaveValue(
    'days-first',
  );
  expect(screen.getByRole('spinbutton', { name: 'Buffer days' })).toHaveValue(
    14,
  );
  expect(
    screen.getAllByText('1.2', { selector: '.pace-value.negative strong' }),
  ).toHaveLength(2);
});

it('keeps the last valid calculation for invalid input and resets drafts on blur', () => {
  renderOverview();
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
    expect(
      screen.getByText('9', { selector: '.pace-value strong' }),
    ).toBeInTheDocument();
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
  expect(screen.getByRole('combobox')).toHaveValue('week-each');
});

it('restores the ECTS-weighted total, updates it for buffers and credit edits, and keeps both bars in flat rows', () => {
  function Harness() {
    const [courses, setCourses] = useState([
      fixtureCourse({
        name: 'Analysis',
        ects: 6,
        items: [],
        categories: [],
        materialPlan: { lectures: { total: 10, completed: 7 } },
      }),
      fixtureCourse({
        name: 'Algebra',
        ects: 3,
        items: [],
        categories: [],
        materialPlan: { lectures: { total: 10, completed: 4 } },
      }),
    ]);
    const update = (course: Course) =>
      setCourses((previous) =>
        previous.map((c) => (c.id === course.id ? course : c)),
      );
    return (
      <Overview
        workspace={{
          ...emptyWorkspace(),
          preferences: { ...emptyWorkspace().preferences, locale: 'en' },
          courses,
        }}
        today="2026-01-16"
        t={translator('en')}
        openCourse={vi.fn()}
        onNewCourse={vi.fn()}
        updateCourse={update}
      />
    );
  }
  const view = render(<Harness />);
  const summary = screen.getByRole('region', {
    name: 'Your overall pace · weighted by ECTS',
  });
  expect(summary.querySelector('.pace-value')).toHaveTextContent(
    '3 days ahead',
  );
  expect(summary).toHaveTextContent('9 ECTS');
  fireEvent.change(screen.getByRole('spinbutton', { name: 'ECTS: Algebra' }), {
    target: { value: '12' },
  });
  expect(summary.querySelector('.pace-value')).toHaveTextContent('On track');
  expect(summary).toHaveTextContent('18 ECTS');
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: 'days-first' },
  });
  fireEvent.change(screen.getByRole('spinbutton', { name: 'Buffer days' }), {
    target: { value: '14' },
  });
  expect(summary.querySelector('.pace-value')).toHaveTextContent(
    '3.5 days behind',
  );
  const analysis = screen.getByRole('article', { name: 'Analysis' });
  expect(
    within(analysis).getByRole('progressbar', {
      name: 'Completed',
    }),
  ).toHaveAttribute('aria-valuenow', '70');
  expect(
    within(analysis).getByRole('progressbar', {
      name: 'Expected',
    }),
  ).toHaveAttribute('aria-valuenow', '65');
  expect(view.container.querySelectorAll('.course-row')).toHaveLength(2);
  expect(
    view.container.querySelector('.course-card, .course-grid, .panel'),
  ).toBeNull();
  fireEvent.change(screen.getByRole('spinbutton', { name: 'ECTS: Algebra' }), {
    target: { value: '' },
  });
  expect(summary).toHaveTextContent('Provisional result');
  expect(summary).toHaveTextContent('6 ECTS');
});
