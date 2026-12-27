// Keeps requests to the free models within KIT's limits: per minute and hour
// over all tabs of this browser, per day and month over all devices.
import {
  FAIR_USE,
  fullest,
  paceWait,
  type Sent,
} from '../../../packages/domain/src/fair-use';
import { usageNow } from './model-usage';
import { ServiceDown } from './service-down';

const KEY = 'back-on-track:sent';
let here: Sent[] = [];
function recent(): Sent[] {
  let stored: unknown = null;
  try {
    stored = JSON.parse(localStorage.getItem(KEY) ?? 'null');
  } catch {
    // Without storage this tab counts for itself.
  }
  const list = Array.isArray(stored) ? (stored as Sent[]) : here;
  return list.filter(
    (one) =>
      typeof one?.at === 'number' &&
      typeof one.tokens === 'number' &&
      one.at > Date.now() - 3_600_000,
  );
}

/**
 * Waits up to a minute until the request fits, then counts it. When the hour
 * is used up, it says so: long work then waits like for a busy service.
 */
export async function paced(
  account: string,
  characters: number,
  signal: AbortSignal,
) {
  const most = fullest(usageNow(account).usage);
  if (most.share >= FAIR_USE.hold) {
    const month = most.id === 'monthTokens';
    throw new ServiceDown(
      `Paused to stay within KIT's fair use: ${Math.round(most.share * 100)}% of ${month ? "this month's" : "today's"} limit for the free models is used. It goes on after midnight (UTC)${month ? ' on the first of next month' : ''}.`,
    );
  }
  // About three characters are one token.
  const tokens = Math.ceil(characters / 3);
  for (let wait; (wait = paceWait(recent(), tokens, Date.now())) > 0;) {
    if (wait > 60_000)
      throw new ServiceDown(
        `Paused to stay within KIT's fair use: this hour's limit for the free models is almost used. It goes on in about ${Math.ceil(wait / 60_000)} minutes.`,
      );
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, wait + 50);
      signal.addEventListener('abort', done);
    });
    signal.throwIfAborted();
  }
  here = [...recent(), { at: Date.now(), tokens }];
  try {
    localStorage.setItem(KEY, JSON.stringify(here));
  } catch {
    // See above.
  }
}
