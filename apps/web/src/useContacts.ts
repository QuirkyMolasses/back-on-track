import { useCallback, useEffect, useState } from 'react';
import { contacts } from './native-app';

const REFRESH_MS = 15_000;
/** The phone's list of watched people, kept fresh while it is on screen. */
export function useContacts() {
  const [state, setState] = useState(contacts);
  const refresh = useCallback(() => setState(contacts()), []);
  const active = state !== null;
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    window.addEventListener('back-on-track:shown', refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      window.removeEventListener('back-on-track:shown', refresh);
    };
  }, [active, refresh]);
  return { state, refresh };
}

/** "vor 3 Tagen", "3 days ago"; the largest unit that fits. */
export function ago(time: number, now: number, locale: string) {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const minutes = Math.round((time - now) / 60_000);
  if (minutes > -60) return format.format(Math.min(0, minutes), 'minute');
  if (minutes > -24 * 60)
    return format.format(Math.round(minutes / 60), 'hour');
  return format.format(Math.round(minutes / (24 * 60)), 'day');
}
