import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { z } from 'zod';
import {
  recoverLegacyWorkspace,
  workspaceSchema,
  workspaceSnapshotSchema,
  type Workspace,
  type WorkspaceSnapshot,
} from '../../../packages/domain/src/index';
import {
  cloud,
  loadLocal,
  parseStoredWorkspace,
  saveLocal,
} from './persistence';
import { readCachedText, writeCachedText } from './private-local-cache';
import { privateLocalKey } from './private-session';
import { pageHidden } from './page-visibility';
import { apiRequest } from './push';
import {
  acknowledge,
  editReplica,
  prepareRequest,
  readReplica,
  replicaKeys,
  receiveSnapshot,
  visibleWorkspace,
  writeReplica,
  type Replica,
} from './workspace-store';
import { errorText } from './ui';
import { recoverClosedTabs, replicaLock } from './workspace-recovery';
import { recordLocalPaceHistory } from './statistics-store';
import { recordLocalCompletedWork } from './pomodoro-store';

export const WorkspaceContext = createContext<{
  snapshot: WorkspaceSnapshot | null;
  refresh: () => Promise<void>;
}>({ snapshot: null, refresh: async () => {} });
export const useWorkspaceSnapshot = () => useContext(WorkspaceContext);

/** Statuses of normal operation, which the app does not need to show. */
const CALM_STATUSES = new Set([
  'In der Cloud gespeichert',
  'Änderungen werden gespeichert …',
  'Verbindung wird hergestellt …',
  'Auf diesem Gerät gespeichert',
]);

export function useWorkspace(account: string | undefined) {
  const key = `back-on-track:v1:${account ?? 'local'}`;
  const [clientId] = useState(() => {
    const id =
      sessionStorage.getItem('bot:workspace-client') ?? crypto.randomUUID();
    sessionStorage.setItem('bot:workspace-client', id);
    return id;
  });
  const replicaKey = useRef(`${account}:${clientId}`);
  const [initial] = useState(() =>
    account ? parseStoredWorkspace(null, key) : loadLocal(key),
  );
  const [workspace, setWorkspace] = useState(initial.workspace);
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [error, setError] = useState(initial.error);
  const [status, setStatus] = useState(
    account ? 'Verbindung wird hergestellt …' : 'Auf diesem Gerät gespeichert',
  );
  const replica = useRef<Replica | null>(null);
  const active = useRef(true);
  const epoch = useRef(0);
  const flushing = useRef(false);
  const refreshPromise = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ready = useRef(false);
  const publish = (next: Replica) => {
    if (!active.current) return;
    const saved = account ? writeReplica(replicaKey.current, next) : undefined;
    replica.current = next;
    setWorkspace(visibleWorkspace(next));
    setSnapshot(next.snapshot);
    setStatus(
      next.pending.length || next.choices?.length || next.request
        ? 'Änderungen werden gespeichert …'
        : next.snapshot.conflicts.length
          ? 'Änderung zur Auswahl vorhanden'
          : 'In der Cloud gespeichert',
    );
    return saved;
  };
  async function flush() {
    if (
      !account ||
      !active.current ||
      !ready.current ||
      flushing.current ||
      !replica.current
    )
      return;
    flushing.current = true;
    try {
      while (
        active.current &&
        replica.current &&
        (replica.current.pending.length ||
          replica.current.choices?.length ||
          replica.current.request)
      ) {
        const prepared = prepareRequest(replica.current);
        const request = prepared.request!;
        await publish(prepared);
        if (!active.current) return;
        const response = z
          .object({ acknowledged: z.array(z.string()) })
          .passthrough()
          .parse(
            await apiRequest(
              '/api/workspace/changes',
              'POST',
              request,
              account,
            ),
          );
        if (!active.current) return;
        const incoming = workspaceSnapshotSchema.parse(response);
        const expected = request.changes.map((c) => c.id);
        if (expected.some((id) => !response.acknowledged.includes(id)))
          throw new Error(
            'Speicherung noch nicht bestätigt. Änderungen bleiben auf diesem Gerät.',
          );
        await publish(
          acknowledge(replica.current, response.acknowledged, incoming),
        );
        setError(null);
      }
    } catch (e) {
      if (active.current) {
        setStatus('Auf diesem Gerät gespeichert · Cloud wird erneut versucht');
        setError(errorText(e));
      }
    } finally {
      flushing.current = false;
    }
  }
  async function refresh() {
    if (!account || !ready.current || !active.current) return;
    if (refreshPromise.current) return refreshPromise.current;
    refreshPromise.current = (async () => {
      try {
        const recoveryError = await recoverClosedTabs(
          account,
          replicaKey.current,
          () => active.current,
        );
        const incoming = workspaceSnapshotSchema.parse(
          await apiRequest('/api/workspace', 'GET', undefined, account),
        );
        if (active.current && replica.current)
          await publish(receiveSnapshot(replica.current, incoming));
        setError(null);
        await flush();
        if (recoveryError && active.current) {
          setError(errorText(recoveryError));
          setStatus(
            'Gesicherte Änderungen aus einem geschlossenen Tab warten auf die Cloud.',
          );
        }
      } catch (e) {
        if (active.current) {
          setError(errorText(e));
          setStatus('Auf diesem Gerät gespeichert · Verbindung unterbrochen');
        }
      } finally {
        refreshPromise.current = null;
      }
    })();
    return refreshPromise.current;
  }
  function update(next: Workspace) {
    try {
      const valid = workspaceSchema.parse(next);
      if (!account) {
        if (initial.error && localStorage.getItem(key))
          localStorage.setItem(`${key}:recovery`, localStorage.getItem(key)!);
        saveLocal(key, valid);
        recordLocalCompletedWork(workspace, valid);
        setWorkspace(valid);
        recordLocalPaceHistory(valid);
        setError(null);
        return true;
      }
      if (!ready.current || !replica.current)
        throw new Error(
          'Bitte warten, bis deine gespeicherten Daten geöffnet sind.',
        );
      void publish(editReplica(replica.current, valid))?.catch(
        (error: unknown) => {
          if (active.current) setError(errorText(error));
        },
      );
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 1000);
      setError(null);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    }
  }
  async function resolve(id: string, choice: 'local' | 'remote') {
    if (!replica.current) return;
    await publish({
      ...replica.current,
      choices: [
        ...(replica.current.choices ?? []).filter((c) => c.id !== id),
        { id, choice },
      ],
    });
    await flush();
  }
  useEffect(() => {
    active.current = true;
    const generation = ++epoch.current;
    let release = () => {};
    const alive = () => active.current && epoch.current === generation;
    if (!account) {
      ready.current = true;
      if (!initial.error) {
        try {
          recordLocalPaceHistory(initial.workspace);
        } catch (error) {
          setError(errorText(error));
        }
      }
      return () => {
        active.current = false;
      };
    }
    async function start() {
      try {
        let cached = await readReplica(replicaKey.current);
        if (!active.current || epoch.current !== generation) return;
        if (cached) {
          await publish(cached);
          if (!alive()) return;
          ready.current = true;
        }
        const recoveryError = await recoverClosedTabs(
          account!,
          replicaKey.current,
          alive,
        );
        const existing = await replicaKeys(account!);
        const incoming = workspaceSnapshotSchema.parse(
          await apiRequest('/api/workspace', 'GET', undefined, account),
        );
        if (!alive()) return;
        const legacyText = cached ? null : await readCachedText(key, account);
        const legacyLocal = parseStoredWorkspace(legacyText, key);
        if (!alive()) return;
        if (!cached) {
          cached = { snapshot: incoming, pending: [], request: null };
          if (
            legacyText &&
            !legacyLocal.error &&
            !localStorage.getItem(`${key}:migrated`) &&
            !existing.some((other) => other !== replicaKey.current)
          ) {
            await writeCachedText(`${key}:recovery`, legacyText, account);
            const archived = new Set(incoming.archive.map((a) => a.course.id));
            const legacy = {
              ...legacyLocal.workspace,
              courses: legacyLocal.workspace.courses.filter(
                (c) => !archived.has(c.id),
              ),
            };
            cached = editReplica(
              cached,
              recoverLegacyWorkspace(legacy, incoming.workspace),
            );
          }
        } else cached = receiveSnapshot(replica.current ?? cached, incoming);
        await publish(cached);
        if (!alive()) return;
        if (legacyText && !legacyLocal.error)
          localStorage.setItem(`${key}:migrated`, 'automatic-sync-v1');
        ready.current = true;
        await flush();
        if (recoveryError && alive()) {
          setError(errorText(recoveryError));
          setStatus(
            'Gesicherte Änderungen aus einem geschlossenen Tab warten auf die Cloud.',
          );
        }
      } catch (e) {
        if (active.current) {
          setError(errorText(e));
          setStatus(
            'Auf diesem Gerät gespeichert · Cloud wird erneut versucht',
          );
        }
      }
    }
    async function ownOutbox(): Promise<void> {
      if (!navigator.locks) {
        await start();
        return;
      }
      try {
        await navigator.locks.request(
          replicaLock(replicaKey.current),
          // A reloading document may briefly retain its old lease. Wait before
          // treating a copied sessionStorage ID as a separate live tab.
          { signal: AbortSignal.timeout(1000) },
          async () => {
            if (!alive()) return;
            await new Promise<void>((resolve) => {
              release = resolve;
              void start();
            });
          },
        );
      } catch (error) {
        if (!alive()) return;
        if (
          !(error instanceof DOMException) ||
          !['TimeoutError', 'AbortError'].includes(error.name)
        )
          throw error;
        const nextClient = crypto.randomUUID();
        sessionStorage.setItem('bot:workspace-client', nextClient);
        replicaKey.current = `${account}:${nextClient}`;
        await ownOutbox();
      }
    }
    void ownOutbox().catch((e) => {
      if (alive()) setError(errorText(e));
    });
    // Live updates only matter for readable storage: an encrypted account's
    // changes live in its vault, which the periodic check already covers.
    // Dropping the channel saves the database a constant change feed.
    let channel: ReturnType<NonNullable<typeof cloud>['channel']> | undefined;
    const liveUpdates = () => {
      const encrypted = privateLocalKey(account) !== undefined;
      if (encrypted && channel) {
        void cloud?.removeChannel(channel);
        channel = undefined;
      } else if (!encrypted && !channel) channel = openChannel();
    };
    const retry = () => {
      liveUpdates();
      if (ready.current) void refresh();
      else void start();
    };
    const interval = setInterval(() => {
      if (!pageHidden()) retry();
    }, 30000);
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    const openChannel = () =>
      cloud
        ?.channel(`workspace:${account}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'workspaces',
            filter: `user_id=eq.${account}`,
          },
          retry,
        )
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'ilias_integrations',
            filter: `user_id=eq.${account}`,
          },
          retry,
        )
        .subscribe();
    // The vault registers once unlocked; check again shortly after start.
    const settle = setTimeout(liveUpdates, 5000);
    liveUpdates();
    return () => {
      clearTimeout(settle);
      active.current = false;
      release();
      clearInterval(interval);
      clearTimeout(timer.current);
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
      if (channel) void cloud?.removeChannel(channel);
    };
  }, [account]); // eslint-disable-line react-hooks/exhaustive-deps
  return {
    workspace,
    snapshot,
    update,
    refresh,
    resolve,
    status,
    /** False while saving works normally; true when the user should know. */
    statusProblem: !CALM_STATUSES.has(status),
    error,
    setError,
    ready: !account || ready.current,
  };
}
