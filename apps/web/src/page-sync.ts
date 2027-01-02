// What every store that keeps a copy on this device needs: one writer at a
// time across tabs, and a fresh check whenever the page is looked at again.

/** Runs `job` while no other tab holds the lock of that name. */
export async function locked<T>(
  name: string,
  job: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  // Only very old browsers have no locks; there the job just runs.
  if (!navigator.locks) return job();
  for (let attempt = 1; ; attempt++) {
    let started = false;
    const begin = () => {
      started = true;
      return job();
    };
    try {
      return await (signal
        ? navigator.locks.request(name, { signal }, begin)
        : navigator.locks.request(name, begin));
    } catch (error) {
      // Chrome gives up a lock that becomes free while the page opens a
      // window. The job has not begun then, so asking again is safe.
      if (started || signal?.aborted || attempt >= 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

/**
 * Background tabs skip periodic server checks: they cost database traffic
 * and nobody is looking. Coming back to the tab fires `focus`.
 */
export const pageHidden = () =>
  typeof document !== 'undefined' && document.visibilityState === 'hidden';

const CHECK_MS = 30_000;
/**
 * Calls `check` when the network or the user comes back and every 30 seconds
 * while the page is visible (without `often` only the former). Returns what
 * stops it.
 */
export function checkRegularly(check: () => void, often = true) {
  window.addEventListener('online', check);
  window.addEventListener('focus', check);
  const timer = setInterval(() => {
    if (often && !pageHidden()) check();
  }, CHECK_MS);
  return () => {
    clearInterval(timer);
    window.removeEventListener('online', check);
    window.removeEventListener('focus', check);
  };
}
