import { pageHidden } from './page-visibility';
import { useEffect, useRef, useState } from 'react';
import {
  fitnessResponseSchema,
  fitnessSnapshotSchema,
  startFitness,
  fitnessDate,
  advanceFitness,
  type FitnessAction,
  type FitnessOutcome,
} from '../../../packages/domain/src/index';
import { apiRequest, ApiResponseError } from './push';
import { errorText } from './ui';
import {
  readFitnessReplica,
  writeFitnessReplica,
  fitnessStorageKey,
  visibleFitness,
  receiveFitness,
  appendFitnessRequest,
  type FitnessReplica,
} from './fitness-store';

export function useFitness(account?: string) {
  const key = fitnessStorageKey(account);
  const [replica, setReplica] = useState<FitnessReplica | null>(null),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true),
    [failed, setFailed] = useState<string | null>(null),
    [clock, setClock] = useState(Date.now());
  const alive = useRef(true),
    flight = useRef<Promise<void> | null>(null),
    accepted = useRef(new Map<string, FitnessOutcome>());
  const zone = useRef(
    Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
  );
  const lock = <T>(action: () => Promise<T>) =>
    navigator.locks
      ? navigator.locks.request(`bot:fitness:${key}:store`, action)
      : action();
  const persist = async (next: FitnessReplica) => {
    await writeFitnessReplica(key, next);
    if (alive.current) setReplica(next);
  };
  async function refresh() {
    if (flight.current) return flight.current;
    const run = async () => {
      try {
        if (account) {
          const snapshot = fitnessSnapshotSchema.parse(
            await apiRequest(
              '/api/fitness?timeZone=' + encodeURIComponent(zone.current),
              'GET',
              undefined,
              account,
            ),
          );
          await lock(async () => {
            const r = (await readFitnessReplica(key)) ?? {
              snapshot,
              pending: [],
            };
            await persist(receiveFitness(r, snapshot));
          });
          while (alive.current) {
            const request = (await readFitnessReplica(key))?.pending[0];
            if (!request) break;
            try {
              const saved = fitnessResponseSchema.parse(
                await apiRequest('/api/fitness', 'POST', request, account),
              );
              await lock(async () => {
                const r = (await readFitnessReplica(key))!;
                await persist(receiveFitness(r, saved, request.requestId));
              });
              if (saved.outcome)
                accepted.current.set(request.requestId, saved.outcome);
            } catch (e) {
              if (
                e instanceof ApiResponseError &&
                (e.status === 400 || e.status === 409)
              )
                setFailed(request.requestId);
              throw e;
            }
          }
        } else
          await lock(async () => {
            const r = await readFitnessReplica(key);
            const state =
              r?.snapshot.state ??
              startFitness(fitnessDate(zone.current), zone.current);
            const next = advanceFitness(state, fitnessDate(state.timeZone));
            if (!r || next !== state)
              await persist({
                snapshot: {
                  revision: (r?.snapshot.revision ?? 0) + 1,
                  state: next,
                },
                pending: [],
              });
            else if (alive.current) setReplica(r);
          });
        if (alive.current) {
          setError('');
          setFailed(null);
          setClock(Date.now());
        }
      } catch (e) {
        if (alive.current) setError(errorText(e));
      } finally {
        if (alive.current) setLoading(false);
      }
    };
    const task = Promise.resolve().then(async () => {
      if (navigator.locks)
        await navigator.locks.request(`bot:fitness:${key}:sync`, run);
      else await run();
    });
    flight.current = task;
    try {
      await task;
    } finally {
      flight.current = null;
    }
  }
  async function change(
    action: FitnessAction,
    onLocalSave?: () => void,
  ): Promise<FitnessOutcome | null> {
    const request = { requestId: crypto.randomUUID(), action };
    try {
      let outcome: FitnessOutcome | null = null;
      await lock(async () => {
        const r = await readFitnessReplica(key);
        if (!r) throw new Error('Fitness is still loading');
        const changed = appendFitnessRequest(r, request, !!account);
        await persist(changed.replica);
        outcome = changed.outcome;
      });
      setClock(Date.now());
      setError('');
      onLocalSave?.();
      if (!account) return outcome;
      if (!navigator.onLine) return null;
      await refresh();
      // A concurrent GET/drain may have completed before the new request was queued.
      if (
        (await readFitnessReplica(key))?.pending.some(
          (r) => r.requestId === request.requestId,
        ) &&
        !error
      )
        await refresh();
      const saved = accepted.current.get(request.requestId) ?? null;
      accepted.current.delete(request.requestId);
      return alive.current ? saved : null;
    } catch (e) {
      if (alive.current) setError(errorText(e));
      return null;
    }
  }
  async function discardRejected() {
    if (!failed) return;
    await lock(async () => {
      const r = await readFitnessReplica(key);
      if (r)
        await persist({
          ...r,
          pending: r.pending.filter((p) => p.requestId !== failed),
        });
    });
    setFailed(null);
    void refresh();
  }
  useEffect(() => {
    alive.current = true;
    void readFitnessReplica(key)
      .then((r) => {
        if (alive.current && r) {
          setReplica(r);
          setLoading(false);
        }
      })
      .catch((e) => {
        if (alive.current) setError(errorText(e));
      });
    void refresh();
    const retry = () => void refresh();
    const storage = (e: StorageEvent) => {
      if (e.key === `bot:fitness:changed:${key}`)
        void readFitnessReplica(key)
          .then((r) => {
            if (alive.current && r) setReplica(r);
          })
          .catch((e) => {
            if (alive.current) setError(errorText(e));
          });
    };
    window.addEventListener('focus', retry);
    window.addEventListener('online', retry);
    window.addEventListener('storage', storage);
    const timer = setInterval(() => {
      setClock(Date.now());
      if (!pageHidden()) void refresh();
    }, 30000);
    return () => {
      alive.current = false;
      clearInterval(timer);
      window.removeEventListener('focus', retry);
      window.removeEventListener('online', retry);
      window.removeEventListener('storage', storage);
    };
  }, [key, account]); // eslint-disable-line react-hooks/exhaustive-deps
  let state = replica?.snapshot.state ?? null,
    projectionError = '';
  try {
    if (replica) state = visibleFitness(replica, clock);
  } catch (e) {
    projectionError = errorText(e);
  }
  return {
    state,
    confirmedState: replica?.snapshot.state ?? null,
    loading,
    error: error || projectionError,
    pending: replica?.pending.length ?? 0,
    change,
    refresh,
    failed,
    discardRejected,
  };
}
