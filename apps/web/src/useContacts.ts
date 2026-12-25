import { useCallback, useEffect, useState } from 'react';
import { contacts } from './native-app';

const REFRESH_MS = 15_000;
/** What the phone knows, kept fresh while it is on screen. `read` stays the same. */
export function usePhone<State>(read: () => State | null) {
  const [state, setState] = useState(read);
  const refresh = useCallback(() => setState(read()), [read]);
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
/** The phone's list of watched people. */
export const useContacts = () => usePhone(contacts);

/** Minutes of the day as a time field has them, and back. */
export const clock = (minutes: number) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
export const minutesOf = (text: string) => {
  const [hours, minutes] = text.split(':').map(Number);
  return hours! * 60 + minutes!;
};

/** "vor 3 Tagen", "3 days ago"; the largest unit that fits. */
export function ago(time: number, now: number, locale: string) {
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  const minutes = Math.round((time - now) / 60_000);
  if (minutes > -60) return format.format(Math.min(0, minutes), 'minute');
  if (minutes > -24 * 60)
    return format.format(Math.round(minutes / 60), 'hour');
  return format.format(Math.round(minutes / (24 * 60)), 'day');
}
