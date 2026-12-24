// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { translator } from '../apps/web/src/i18n';
import { ContactReminders } from '../apps/web/src/ContactReminders';
import { OverviewContacts } from '../apps/web/src/OverviewContacts';
import { AndroidApp } from '../apps/web/src/AndroidApp';
import { ago } from '../apps/web/src/useContacts';

const t = translator('en');
const now = Date.now();
const person = (name: string, fields = {}) => ({
  name,
  minutes: 60,
  quietFrom: 1380,
  quietTo: 480,
  lastMessage: 0,
  lastCall: 0,
  lastAnswer: 0,
  since: 0,
  read: false,
  ...fields,
});
let state: {
  access: boolean;
  installed: boolean;
  people: ReturnType<typeof person>[];
  seen: string[];
};
const phone = {
  version: () => 2,
  contacts: () => JSON.stringify(state),
  saveContacts: vi.fn((text: string) => {
    state.people = (JSON.parse(text) as { name: string }[]).map((row) =>
      person(row.name, row),
    );
  }),
  answered: vi.fn((name: string) => {
    state.people = state.people.map((row) =>
      row.name === name ? { ...row, since: 0 } : row,
    );
  }),
  openSettings: vi.fn(),
  updatesAllowed: vi.fn(() => false),
  update: vi.fn(),
};
beforeEach(() => {
  vi.clearAllMocks();
  state = { access: true, installed: true, people: [], seen: [] };
  vi.stubGlobal('BackOnTrackAndroid', phone);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows nothing outside the Android app', () => {
  vi.stubGlobal('BackOnTrackAndroid', undefined);
  const { container } = render(
    <>
      <ContactReminders t={t} />
      <OverviewContacts locale="en" t={t} />
    </>,
  );
  expect(container).toBeEmptyDOMElement();
});

it('adds people once, by name or from recent senders, and changes their times', () => {
  state.seen = ['Tom'];
  render(<ContactReminders t={t} />);
  fireEvent.click(screen.getByRole('button', { name: 'Tom' }));
  expect(screen.queryByRole('button', { name: 'Tom' })).toBeNull();
  fireEvent.change(screen.getByLabelText('Name, exactly as in Signal'), {
    target: { value: ' tom ' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Add' }));
  expect(state.people).toHaveLength(1);
  expect(state.people[0]).toMatchObject({ name: 'Tom', minutes: 60 });
  fireEvent.change(screen.getByLabelText('Remind after'), {
    target: { value: '30' },
  });
  fireEvent.change(screen.getByLabelText('Quiet from'), {
    target: { value: '22:30' },
  });
  expect(state.people[0]).toMatchObject({
    minutes: 30,
    quietFrom: 1350,
    quietTo: 480,
  });
  fireEvent.click(screen.getByRole('button', { name: 'Delete: Tom' }));
  expect(state.people).toEqual([]);
});

it('explains the missing access and opens the right settings', () => {
  state.access = false;
  render(<ContactReminders t={t} />);
  fireEvent.click(screen.getByRole('button', { name: 'Open access' }));
  fireEvent.click(screen.getByRole('button', { name: 'Open app info' }));
  expect(phone.openSettings.mock.calls).toEqual([['notifications'], ['app']]);
});

it('lists who waits first and takes an answer', () => {
  state.people = [
    person('Ben', { lastMessage: now - 3 * 86_400_000 }),
    person('Dana', { lastCall: now - 2 * 3_600_000 }),
    person('Anna', { lastMessage: now - 60_000, since: now - 42 * 60_000 }),
  ];
  render(<OverviewContacts locale="en" t={t} />);
  expect(
    screen.getAllByRole('listitem').map((row) => row.textContent?.trim()),
  ).toEqual([
    'AnnaUnread, wrote 42 minutes ago Answered',
    'DanaCalled 2 hours ago',
    'BenWrote 3 days ago',
  ]);
  fireEvent.click(screen.getByRole('button', { name: 'Answered: Anna' }));
  expect(phone.answered).toHaveBeenCalledWith('Anna');
  expect(screen.queryByRole('button')).toBeNull();
});

it('asks once for updates, then the app looks after itself', () => {
  const { rerender } = render(<AndroidApp t={t} />);
  fireEvent.click(
    screen.getByRole('button', { name: 'Allow automatic updates' }),
  );
  expect(phone.openSettings).toHaveBeenCalledWith('install');
  phone.updatesAllowed.mockReturnValue(true);
  fireEvent(window, new Event('back-on-track:shown'));
  rerender(<AndroidApp t={t} />);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByText(/install themselves/)).toBeInTheDocument();
});

it('names times in the largest fitting unit', () => {
  expect(ago(now, now, 'en')).toBe('this minute');
  expect(ago(now + 5000, now, 'en')).toBe('this minute');
  expect(ago(now - 90 * 60_000, now, 'en')).toMatch(/hours? ago/);
  expect(ago(now - 86_400_000, now, 'en')).toBe('yesterday');
});
