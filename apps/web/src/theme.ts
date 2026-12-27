// Dark unless chosen otherwise, from the first moment on: index.html is dark
// before any script runs, and what was shown last is known before the account
// is unlocked.
import { useSyncExternalStore } from 'react';
import type { Workspace } from '../../../packages/domain/src/index';

type Choice = Workspace['preferences']['theme'];
type Shown = Exclude<Choice, 'system'>;

const SHOWN = 'back-on-track:theme-shown';
/**
 * `system` is also what every account starts with, so it says nothing about a
 * wish. It is followed on the devices where it was picked; elsewhere it is dark.
 */
const FOLLOWS = 'back-on-track:theme-follows-system';
const CHANGED = 'back-on-track:theme';

function read(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function write(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Only remembered for the next start.
  }
}

/** What counts on this device. */
export function useTheme(stored: Choice): Choice {
  const follows = useSyncExternalStore(
    (listener) => {
      window.addEventListener(CHANGED, listener);
      return () => window.removeEventListener(CHANGED, listener);
    },
    () => read(FOLLOWS) === 'true',
  );
  return stored === 'system' && !follows ? 'dark' : stored;
}
export function followSystem(on: boolean) {
  write(FOLLOWS, String(on));
  window.dispatchEvent(new Event(CHANGED));
}

export function showTheme(theme: Shown) {
  document.documentElement.dataset.theme = theme;
  // The browser's bar has the colour of the page (--bg).
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', theme === 'dark' ? '#1b1815' : '#faf6ef');
  write(SHOWN, theme);
}
/** Before anything is drawn. */
export const startTheme = () =>
  showTheme(read(SHOWN) === 'light' ? 'light' : 'dark');
