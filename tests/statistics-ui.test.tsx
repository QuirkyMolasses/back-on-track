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
import { StatisticsPage } from '../apps/web/src/StatisticsPage';
import { translator } from '../apps/web/src/i18n';
import { recordLocalPaceHistory } from '../apps/web/src/statistics-store';
import { emptyWorkspace, type Workspace } from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';
import { apiRequest } from '../apps/web/src/push';

vi.mock('../apps/web/src/push', () => ({ apiRequest: vi.fn() }));
beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
});
afterEach(cleanup);
function workspace(): Workspace {
  return {
    ...emptyWorkspace(),
    preferences: { ...emptyWorkspace().preferences, locale: 'en' },
    courses: [
      fixtureCourse({
        name: 'Analysis',
        ects: 6,
        items: [],
        categories: [],
        materialPlan: { lectures: { total: 10, completed: 5 } },
      }),
    ],
  };
}

it('keeps the last local state per Berlin day and shows buffer comparisons, exact daily values and a keyboard day selector', async () => {
  const state = workspace();
  recordLocalPaceHistory(state, new Date('2026-01-10T08:00:00Z'));
  state.courses[0]!.materialPlan!.lectures!.completed = 6;
  recordLocalPaceHistory(state, new Date('2026-01-10T22:00:00Z'));
  const renderPage = () =>
    render(
      <StatisticsPage
        workspace={state}
        today="2026-01-13"
        t={translator('en')}
      />,
    );
  const view = renderPage();
  const table = await screen.findByRole('table');
  expect(within(table).getAllByRole('row')).toHaveLength(4);
  expect(table).toHaveTextContent('8 days ahead');
  expect(table).toHaveTextContent('6 days ahead');
  expect(
    within(table).getAllByText('Last saved state carried forward'),
  ).toHaveLength(2);
  expect(
    screen.getByRole('img', { name: /Days ahead or behind over time/ }),
  ).toBeInTheDocument();
  const slider = screen.getByRole('slider', {
    name: 'Select a day in history',
  });
  fireEvent.change(slider, { target: { value: '0' } });
  expect(view.container.querySelector('output')).toHaveTextContent(
    '8 days ahead',
  );
  fireEvent.change(screen.getByRole('combobox', { name: 'Compare buffers' }), {
    target: { value: 'days-each' },
  });
  const input = screen.getByRole('spinbutton', { name: 'Buffer days' });
  fireEvent.change(input, { target: { value: '14' } });
  expect(view.container.querySelector('output')).toHaveTextContent(
    '3.8 days ahead',
  );
  fireEvent.change(input, { target: { value: '1.5' } });
  expect(input).toHaveAttribute('aria-invalid', 'true');
  fireEvent.blur(input);
  expect(input).toHaveValue(14);
  fireEvent.change(screen.getByRole('combobox', { name: 'Compare buffers' }), {
    target: { value: 'days-plan' },
  });
  expect(screen.getByText(/in no exam’s buffer/)).toBeInTheDocument();
  view.unmount();
  renderPage();
  expect(screen.getByRole('combobox', { name: 'Compare buffers' })).toHaveValue(
    'days-plan',
  );
  expect(screen.getByRole('spinbutton', { name: 'Buffer days' })).toHaveValue(
    14,
  );
});

it('omits current-day and import-only history instead of applying today’s progress to the past', async () => {
  const state = workspace();
  state.history.push({
    id: crypto.randomUUID(),
    at: '2026-01-01T10:00:00Z',
    courseId: state.courses[0]!.id,
    added: 12,
    updated: 0,
    warnings: [],
  });
  recordLocalPaceHistory(state, new Date('2026-01-13T08:00:00Z'));
  render(
    <StatisticsPage
      workspace={state}
      today="2026-01-13"
      t={translator('en')}
    />,
  );
  expect(
    await screen.findByRole('heading', { name: 'No completed days yet' }),
  ).toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

it('shows missing ECTS as unavailable overall and allows selecting a course without ECTS', async () => {
  const state = workspace();
  state.courses[0]!.ects = null;
  recordLocalPaceHistory(state, new Date('2026-01-10T22:00:00Z'));
  render(
    <StatisticsPage
      workspace={state}
      today="2026-01-11"
      t={translator('en')}
    />,
  );
  const table = await screen.findByRole('table');
  expect(table).toHaveTextContent('No calculable value');
  fireEvent.change(
    screen.getByRole('combobox', { name: 'Show progress for' }),
    { target: { value: state.courses[0]!.id } },
  );
  expect(table).toHaveTextContent('5 days ahead');
});

it('does not silently show an empty history on a failed API request and supports retry', async () => {
  vi.mocked(apiRequest)
    .mockRejectedValueOnce(new Error('Connection interrupted'))
    .mockResolvedValueOnce({ entries: [], nextBefore: null });
  render(
    <StatisticsPage
      workspace={workspace()}
      today="2026-01-11"
      account="account-a"
      t={translator('en')}
    />,
  );
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Connection interrupted',
  );
  expect(screen.queryByText('No completed days yet')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Reload history' }));
  expect(
    await screen.findByRole('heading', { name: 'No completed days yet' }),
  ).toBeInTheDocument();
  expect(apiRequest).toHaveBeenLastCalledWith(
    '/api/statistics',
    'GET',
    undefined,
    'account-a',
  );
});
