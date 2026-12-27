// Remembers the questions being answered on this device. The mark in local
// storage holds only the chat's id; the content is in the encrypted vault.
import { z } from 'zod';
import {
  pendingWorkSchema,
  type PendingWork,
} from '../../../packages/domain/src/pending-work';
import type { PrivateVaultController } from './private-vault-controller';
import { removeWorkState, saveWorkState, type WorkState } from './work-state';

const PATH = '/api/assistant/pending';
const prefix = (account: string) => `back-on-track:answering:${account}:`;

export function markedChats(account: string) {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(prefix(account)))
      .map((key) => key.slice(prefix(account).length));
  } catch {
    return [];
  }
}
export function markChat(account: string, id: string, working: boolean) {
  try {
    if (working) localStorage.setItem(prefix(account) + id, '1');
    else localStorage.removeItem(prefix(account) + id);
  } catch {
    // Without storage the work ends with the tab.
  }
}
export const readPending = async (vault: PrivateVaultController) =>
  z
    .object({ pending: z.array(pendingWorkSchema) })
    .parse(await vault.api(PATH, 'GET')).pending;

/** Only one tab works on a chat; another waits until that one is gone. */
export const alone = <T>(
  account: string,
  id: string,
  work: () => Promise<T>,
) =>
  navigator.locks
    ? (navigator.locks.request(prefix(account) + id, work) as Promise<T>)
    : work();

/**
 * Saves the state of the work while it grows: in the vault now and then, and
 * all of it on this device with every step.
 */
export function pendingKeeper(
  vault: PrivateVaultController,
  first: Omit<PendingWork, 'savedAt'>,
  encryptionKey: CryptoKey,
) {
  let keeping: Promise<unknown> = Promise.resolve();
  let waiting: WorkState | null = null;
  let state = first;
  let savedAt = 0;
  let saving: Promise<unknown> = Promise.resolve();
  let ended = false;
  const save = () => {
    if (ended) return;
    savedAt = Date.now();
    saving = saving
      .then(() =>
        ended
          ? undefined
          : vault.api(PATH, 'PUT', {
              ...state,
              savedAt: new Date().toISOString(),
            }),
      )
      // Offline the vault keeps it; nothing here may stop the work.
      .catch(() => {});
  };
  // Before a phone or browser may end the page, the newest state is saved.
  const hidden = () => {
    if (document.visibilityState === 'hidden') save();
  };
  // Closing a page breaks off its requests. That is no failure: the work goes
  // on when the app is open again.
  let leaving = false;
  const leave = () => {
    leaving = true;
    // Still here after all, for example after "stay on this page".
    setTimeout(() => (leaving = false), 5_000);
  };
  window.addEventListener('beforeunload', leave);
  window.addEventListener('pagehide', leave);
  document.addEventListener('visibilitychange', hidden);
  markChat(vault.account, first.id, true);
  save();
  return {
    /** `now`: too important to wait for the next time. */
    update(change: Partial<PendingWork>, now = false) {
      state = { ...state, ...change };
      if (now || Date.now() - savedAt > 45_000) save();
    },
    keep(
      loop: WorkState['loop'],
      steps: WorkState['steps'],
      before: WorkState['before'] = [],
    ) {
      const idle = !waiting;
      waiting = { form: 1, question: state.question, loop, steps, before };
      // Steps that come while one is written are written as one.
      if (idle)
        keeping = keeping.then(async () => {
          const next = waiting;
          waiting = null;
          if (next && !ended)
            await saveWorkState(encryptionKey, vault.account, first.id, next)
              // A full disk must not stop the work.
              .catch(() => {});
        });
    },
    /**
     * `forget`: finished, stopped or failed; otherwise it goes on later. What
     * failed can be asked again and then goes on where it was (`again`).
     */
    end(forget: boolean, again = false) {
      ended = true;
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('beforeunload', leave);
      window.removeEventListener('pagehide', leave);
      if (!forget || leaving) return;
      markChat(vault.account, first.id, false);
      if (!again)
        void keeping
          .then(() => removeWorkState(vault.account, first.id))
          .catch(() => {});
      void saving
        .then(() => vault.api(PATH, 'DELETE', { id: first.id }))
        .catch(() => {});
    },
  };
}
