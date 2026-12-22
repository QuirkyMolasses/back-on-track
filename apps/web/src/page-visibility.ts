/**
 * Background tabs skip periodic server checks: they cost database traffic
 * and nobody is looking. Coming back to the tab fires `focus`, which every
 * poller already answers with a fresh check.
 */
export const pageHidden = () =>
  typeof document !== 'undefined' && document.visibilityState === 'hidden';
