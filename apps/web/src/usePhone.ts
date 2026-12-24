import { useSyncExternalStore } from 'react';

const query = () => globalThis.matchMedia?.('(max-width: 520px)');
const subscribe = (listener: () => void) => {
  const media = query();
  media?.addEventListener?.('change', listener);
  return () => media?.removeEventListener?.('change', listener);
};
/** A phone-sized window, the same width as in the styles. */
export const usePhone = () =>
  useSyncExternalStore(
    subscribe,
    () => query()?.matches ?? false,
    () => false,
  );
