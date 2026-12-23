// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { App } from '../apps/web/src/App';
import {
  addDays,
  createCourse,
  emptyWorkspace,
  todayInBerlin,
} from '../packages/domain/src/index';
beforeEach(() => {
  localStorage.clear();
  location.hash = '';
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute('open');
  };
});
afterEach(cleanup);

it('tracks weighted project deliverables and hides schedule pace when the deadline is removed', () => {
  const workspace = emptyWorkspace();
  workspace.preferences.locale = 'en';
  localStorage.setItem('back-on-track:v1:local', JSON.stringify(workspace));
  const app = render(<App />);
  fireEvent.click(screen.getByRole('button', { name: 'Projects' }));
  expect(location.hash).toBe('#projects');
  fireEvent.click(screen.getByRole('button', { name: 'New project' }));
  const today = todayInBerlin();
  const start = addDays(today, -5);
  const deadline = addDays(today, 5);
  let dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText('Project name'), {
    target: { value: 'Portfolio' },
  });
  fireEvent.change(dialog.getByLabelText('Start date'), {
    target: { value: start },
  });
  fireEvent.change(dialog.getByLabelText('Deadline'), {
    target: { value: deadline },
  });
  fireEvent.click(dialog.getByRole('button', { name: 'Save' }));

  const card = () => screen.getByRole('article', { name: 'Portfolio' });
  for (const [title, weight] of [
    ['Build', '3'],
    ['Review', '1'],
  ] as const) {
    fireEvent.click(
      within(card()).getByRole('button', { name: 'Add deliverable' }),
    );
    dialog = within(screen.getByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('Title'), {
      target: { value: title },
    });
    fireEvent.change(dialog.getByLabelText('Weight'), {
      target: { value: weight },
    });
    fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
  }
  expect(card()).toHaveTextContent('20 days behind');
  fireEvent.click(within(card()).getByRole('checkbox', { name: 'Build' }));
  expect(within(card()).getByRole('progressbar')).toHaveAttribute(
    'aria-valuenow',
    '75',
  );
  expect(card()).toHaveTextContent('10 days ahead');

  fireEvent.click(within(card()).getByRole('button', { name: 'Edit project' }));
  dialog = within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByRole('checkbox', { name: 'No deadline' }));
  fireEvent.click(dialog.getByRole('button', { name: 'Save' }));
  app.unmount();
  render(<App />);

  expect(
    screen.getByRole('heading', { name: 'Projects', level: 1 }),
  ).toBeVisible();
  expect(within(card()).getByRole('checkbox', { name: 'Build' })).toBeChecked();
  expect(within(card()).getByRole('progressbar')).toHaveAttribute(
    'aria-valuenow',
    '75',
  );
  expect(card()).toHaveTextContent('No deadline');
  expect(card()).not.toHaveTextContent(/days ahead|days behind|on track/i);
});

it('logs a process and shares it between projects with independent weights', async () => {
  const today = todayInBerlin();
  const workspace = emptyWorkspace();
  workspace.preferences.locale = 'en';
  workspace.projects = ['Writing', 'Learning'].map((name) => ({
    id: crypto.randomUUID(),
    name,
    dates: { startDate: today, deadline: addDays(today, 7) },
    deliverables: [],
  }));
  localStorage.setItem('back-on-track:v1:local', JSON.stringify(workspace));
  location.hash = '#projects';
  const app = render(<App />);
  fireEvent.click(screen.getByRole('button', { name: 'New process' }));
  const dialog = () => within(screen.getByRole('dialog'));
  fireEvent.change(dialog().getByLabelText('Process name'), {
    target: { value: 'Practice' },
  });
  fireEvent.change(dialog().getByLabelText('Unit'), {
    target: { value: 'sessions' },
  });
  fireEvent.change(dialog().getByLabelText('Weekly target'), {
    target: { value: '7' },
  });
  fireEvent.click(dialog().getByRole('button', { name: 'Save' }));

  const process = screen.getByRole('article', { name: 'Practice' });
  fireEvent.click(
    within(process).getByRole('button', { name: 'Log activity' }),
  );
  fireEvent.change(dialog().getByLabelText('Amount'), {
    target: { value: '2' },
  });
  fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
  await waitFor(() =>
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
  );
  expect(process).toHaveTextContent('2 days ahead');
  const saved = JSON.parse(localStorage.getItem('back-on-track:v1:local')!);

  for (const [name, weight] of [
    ['Writing', '2'],
    ['Learning', '3'],
  ] as const) {
    const project = screen.getByRole('article', { name });
    fireEvent.click(
      within(project).getByRole('button', { name: 'Link project or process' }),
    );
    fireEvent.change(dialog().getByLabelText('Project or process'), {
      target: { value: saved.processes[0].id },
    });
    fireEvent.change(dialog().getByLabelText('Weight'), {
      target: { value: weight },
    });
    fireEvent.click(dialog().getByRole('button', { name: 'Save' }));
    expect(project.querySelector('.project-progress')).toHaveTextContent(
      `${2 * Number(weight)} days ahead`,
    );
  }
  app.unmount();
  render(<App />);
  expect(
    screen
      .getByRole('article', { name: 'Writing' })
      .querySelector('.project-progress'),
  ).toHaveTextContent('4 days ahead');
  expect(
    screen
      .getByRole('article', { name: 'Learning' })
      .querySelector('.project-progress'),
  ).toHaveTextContent('6 days ahead');
});

describe('German app and accessible course creation', () => {
  it('shows an honest empty workspace without sample courses', () => {
    render(<App />);
    expect(
      screen.getByText('Ein guter Plan beginnt mit einem Kurs.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Archivierte Kurse (0)')).toBeInTheDocument();
    // Without courses the empty state replaces the course summary tile.
    expect(
      screen.queryByText('Deine Gesamtlage · nach ECTS'),
    ).not.toBeInTheDocument();
  });
  it('creates and persists a course, showing missing-work state', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Kurs anlegen' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Kursname'), {
      target: { value: 'Algebra' },
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Kurs anlegen' }),
    );
    expect(
      await screen.findByRole('heading', { name: 'Algebra', level: 1 }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Noch kein gewichtetes Lernmaterial'),
    ).toBeInTheDocument();
    expect(
      JSON.parse(localStorage.getItem('back-on-track:v1:local')!).courses[0]
        .name,
    ).toBe('Algebra');
  });
  it('can switch locale through centralized messages', async () => {
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: 'Einstellungen' }));
    fireEvent.change(await screen.findByLabelText('Sprache'), {
      target: { value: 'en' },
    });
    expect(
      screen.getByRole('heading', { name: 'Settings', level: 1 }),
    ).toBeInTheDocument();
  });
  it.each([
    ['de', 'Notizen an mich selbst', 'Zur Übersicht'],
    ['en', 'Notes to myself', 'Back to overview'],
  ] as const)(
    'saves separate course notes immediately and retains edits and clearing after reopening (%s)',
    async (locale, label, back) => {
      const algebra = createCourse('Algebra', '2026-01-01');
      const physics = createCourse('Physics', '2026-01-01');
      const workspace = emptyWorkspace();
      workspace.preferences.locale = locale;
      workspace.courses = [algebra, physics];
      localStorage.setItem('back-on-track:v1:local', JSON.stringify(workspace));
      location.hash = `#course/${algebra.id}`;
      const app = render(<App />);
      // Courses open from the overview's links, which set this address.
      const openCourse = (id: string) =>
        act(() => {
          location.hash = `#course/${id}`;
          window.dispatchEvent(new HashChangeEvent('hashchange'));
        });
      const note = 'Review eigenvalues.\nAsk about the proof.';
      fireEvent.change(await screen.findByRole('textbox', { name: label }), {
        target: { value: note },
      });
      fireEvent.click(screen.getByRole('button', { name: back }));
      openCourse(physics.id);
      expect(screen.getByRole('textbox', { name: label })).toHaveValue('');
      fireEvent.change(screen.getByRole('textbox', { name: label }), {
        target: { value: 'Revise forces.' },
      });
      fireEvent.click(screen.getByRole('button', { name: back }));
      openCourse(algebra.id);
      app.unmount();
      const reopened = render(<App />);
      expect(screen.getByRole('textbox', { name: label })).toHaveValue(note);
      fireEvent.change(screen.getByRole('textbox', { name: label }), {
        target: { value: '' },
      });
      reopened.unmount();
      render(<App />);
      expect(screen.getByRole('textbox', { name: label })).toHaveValue('');
      fireEvent.click(screen.getByRole('button', { name: back }));
      openCourse(physics.id);
      expect(screen.getByRole('textbox', { name: label })).toHaveValue(
        'Revise forces.',
      );
    },
  );
});
