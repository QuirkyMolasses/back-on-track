// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { translator } from '../apps/web/src/i18n';
import { MorningLight } from '../apps/web/src/MorningLight';

const t = translator('en');
let state: Record<string, number | boolean>;
const phone = {
  light: () => JSON.stringify(state),
  saveLight: vi.fn((text: string) => {
    state = { ...state, ...(JSON.parse(text) as typeof state) };
  }),
  testLight: vi.fn(),
};
const requestPermission = vi.fn(async () => 'granted');
beforeEach(() => {
  vi.clearAllMocks();
  state = {
    ...{ on: false, seconds: 120, from: 240, to: 720 },
    ...{ levels: 45, next: 0, lights: false },
  };
  vi.stubGlobal('BackOnTrackAndroid', phone);
  vi.stubGlobal('Notification', { requestPermission });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = () => render(<MorningLight locale="en" t={t} />);

it('shows nothing in a browser or in an app from before the light', () => {
  for (const app of [undefined, {}]) {
    vi.stubGlobal('BackOnTrackAndroid', app);
    expect(show().container).toBeEmptyDOMElement();
  }
});

it('switches the light on and changes its times', () => {
  show();
  expect(screen.queryByLabelText('Alarms from')).toBeNull();
  fireEvent.click(screen.getByLabelText('Light with morning alarms'));
  expect(requestPermission).toHaveBeenCalled();
  expect(screen.getByRole('status')).toHaveTextContent('No alarm is set');
  fireEvent.change(screen.getByLabelText('Full brightness after'), {
    target: { value: '300' },
  });
  fireEvent.change(screen.getByLabelText('Alarms from'), {
    target: { value: '05:30' },
  });
  expect(JSON.parse(phone.saveLight.mock.lastCall![0])).toEqual({
    ...{ on: true, seconds: 300, from: 330, to: 720 },
  });
  fireEvent.click(screen.getByRole('button', { name: /Test the light/ }));
  expect(phone.testLight).toHaveBeenCalled();
});

it('names the next alarm and whether it gets the light', () => {
  Object.assign(state, {
    ...{ on: true, lights: true },
    next: new Date(2026, 11, 26, 7, 5).getTime(),
  });
  show();
  expect(screen.getByRole('status')).toHaveTextContent(
    /^Next light: Saturday.*7:05/,
  );
  state.lights = false;
  fireEvent(window, new Event('back-on-track:shown'));
  expect(screen.getByRole('status')).toHaveTextContent('outside these times');
});

it('says what the flashlight cannot do', () => {
  Object.assign(state, { on: true, levels: 1 });
  show();
  expect(screen.getByText(/cannot dim/)).toBeInTheDocument();
  expect(screen.queryByLabelText('Full brightness after')).toBeNull();
  state.levels = 0;
  fireEvent(window, new Event('back-on-track:shown'));
  expect(screen.getByText(/no flashlight/)).toBeInTheDocument();
  expect(screen.queryByRole('checkbox')).toBeNull();
});
