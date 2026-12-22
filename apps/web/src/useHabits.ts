import { pageHidden } from './page-visibility';
import { useEffect, useRef, useState } from 'react';
import {
  habitsSnapshotSchema,
  emptyHabits,
  finalizeHabitFreezes,
  type HabitAction,
} from '../../../packages/domain/src/index';
import { apiRequest, ApiResponseError } from './push';
import { errorText } from './ui';
import { readLocalPaceHistory } from './statistics-store';
import {
  habitsStorageKey,
  readHabitsReplica,
  visibleHabits,
  editHabitsReplica,
  receiveHabits,
  type HabitsReplica,
} from './habits-store';
import { writeCachedText } from './private-local-cache';

export function useHabits(today: string, account?: string) {
  const key = habitsStorageKey(account);
  const [replica, setReplica] = useState<HabitsReplica>({
    snapshot: emptyHabits(),
    pending: [],
  });
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(!!account);
  const [failedRequest, setFailedRequest] = useState<string | null>(null);
  const alive = useRef(true),
    busy = useRef(false);
  const read = () => readHabitsReplica(key, account);
  const persist = async (next: HabitsReplica) => {
    await writeCachedText(key, JSON.stringify(next), account);
    if (alive.current) {
      setReplica(next);
      setReady(true);
    }
  };
  async function locked<T>(action: () => Promise<T>): Promise<T> {
    return navigator.locks
      ? navigator.locks.request(`${key}:store`, action)
      : action();
  }
  async function refresh() {
    if (!alive.current || busy.current) return;
    if (!account) {
      try {
        await locked(async () => {
          const current = await read();
          const next = finalizeHabitFreezes(
            current.snapshot,
            readLocalPaceHistory(),
            today,
          );
          if (next !== current.snapshot)
            await persist({
              ...current,
              snapshot: { ...next, revision: next.revision + 1 },
            });
          else if (alive.current) {
            setReplica(current);
            setReady(true);
          }
        });
      } catch (error) {
        if (alive.current) setError(errorText(error));
      }
      return;
    }
    busy.current = true;
    const run = async () => {
      let requestId: string | null = null;
      try {
        const existing = await read();
        if (!alive.current) return;
        if (localStorage.getItem(key) !== null) {
          setReplica(existing);
          setReady(true);
        }
        const snapshot = habitsSnapshotSchema.parse(
          await apiRequest('/api/habits', 'GET', undefined, account),
        );
        if (!alive.current) return;
        await locked(async () =>
          persist(receiveHabits(await read(), snapshot)),
        );
        while (alive.current) {
          const request = (await read()).pending[0];
          if (!request) break;
          requestId = request.requestId;
          const saved = habitsSnapshotSchema.parse(
            await apiRequest('/api/habits', 'POST', request, account),
          );
          if (!alive.current) return;
          await locked(async () =>
            persist(receiveHabits(await read(), saved, request.requestId)),
          );
        }
        if (alive.current) {
          setError('');
          setFailedRequest(null);
        }
      } catch (error) {
        if (alive.current) {
          setError(errorText(error));
          if (error instanceof ApiResponseError && error.status === 400)
            setFailedRequest(requestId);
        }
      }
    };
    try {
      if (navigator.locks)
        await navigator.locks.request(
          `${key}:sync`,
          { ifAvailable: true },
          (lock) => (lock ? run() : undefined),
        );
      else await run();
    } finally {
      busy.current = false;
      if (alive.current) setLoading(false);
    }
  }
  async function change(action: HabitAction, initializeProgram = false) {
    if (!ready) return;
    try {
      await locked(async () =>
        persist(
          editHabitsReplica(
            await read(),
            action,
            today,
            !!account,
            account ? [] : readLocalPaceHistory(),
            initializeProgram,
          ),
        ),
      );
      setError('');
      void refresh();
    } catch (error) {
      if (alive.current) setError(errorText(error));
    }
  }
  async function discardRejected() {
    if (!failedRequest) return;
    await locked(async () => {
      const next = await read();
      await persist({
        ...next,
        pending: next.pending.filter((r) => r.requestId !== failedRequest),
      });
    });
    setFailedRequest(null);
    void refresh();
  }
  useEffect(() => {
    alive.current = true;
    const onStorage = async (event: StorageEvent) => {
      if (event.key !== key) return;
      try {
        const next = await read();
        if (!alive.current) return;
        setReplica(next);
        setReady(true);
      } catch (error) {
        if (alive.current) setError(errorText(error));
      }
    };
    const retry = () => void refresh();
    window.addEventListener('storage', onStorage);
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    const timer = account
      ? setInterval(() => {
          if (!pageHidden()) retry();
        }, 30000)
      : undefined;
    void refresh();
    return () => {
      alive.current = false;
      clearInterval(timer);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
    };
  }, [account, key, today]); // eslint-disable-line react-hooks/exhaustive-deps
  let snapshot = replica.snapshot,
    validationError = '';
  try {
    snapshot = visibleHabits(replica, today);
  } catch (error) {
    validationError = errorText(error);
  }
  return {
    snapshot,
    ready,
    loading,
    pending: replica.pending.length,
    error: error || validationError,
    change,
    refresh,
    failedRequest,
    discardRejected,
  };
}
