import { useEffect, useRef, useState } from 'react';
import type {
  AgentMemoryProposal,
  AgentScope,
} from '../../../packages/domain/src/agent';
import {
  approvedAgentMemory,
  latestAgentMemory,
  listAgentMemory,
  promoteProjectMemory,
  saveProjectMemory,
  type AgentMemory,
} from './agent-memory';
import { errorText, type Confirm, type T } from './ui';

type Scope = 'project' | 'global';
type MemorySet = Record<Scope, AgentMemory[]>;

export function useAgentMemory(
  account: string,
  scope: AgentScope,
  key: CryptoKey,
) {
  const [revisions, setRevisions] = useState<MemorySet>({
    project: [],
    global: [],
  });
  const [selected, setSelected] = useState<Record<Scope, string[]>>({
    project: [],
    global: [],
  });
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const operation = useRef(false);
  const lifetime = useRef<AbortSignal>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    void Promise.all([
      listAgentMemory(account, scope, key),
      listAgentMemory(account, 'global', key),
    ])
      .then(([project, global]) => {
        if (controller.signal.aborted) return;
        setRevisions({ project, global });
        setSelected({
          project: latestAgentMemory(project)
            .slice(0, 24)
            .map(({ id }) => id),
          global: [],
        });
        setReady(true);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(errorText(failure));
      });
    return () => controller.abort();
  }, [account, key, scope]);

  const latest = {
    project: latestAgentMemory(revisions.project),
    global: latestAgentMemory(revisions.global),
  };

  function select(kind: Scope, id: string, checked: boolean) {
    setSelected((current) => ({
      ...current,
      [kind]: checked
        ? [...current[kind], id].slice(0, 24)
        : current[kind].filter((value) => value !== id),
    }));
  }

  async function update(
    kind: Scope,
    action: (signal: AbortSignal) => Promise<AgentMemory>,
  ) {
    const signal = lifetime.current;
    if (!signal || signal.aborted || operation.current) return false;
    operation.current = true;
    setSaving(true);
    setError('');
    try {
      const entry = await action(signal);
      if (signal.aborted) return false;
      setRevisions((current) => ({
        ...current,
        [kind]: [
          entry,
          ...current[kind].filter(
            (prior) =>
              prior.id !== entry.id || prior.revision !== entry.revision,
          ),
        ],
      }));
      if (kind === 'project')
        setSelected((current) => ({
          ...current,
          project: [...new Set([entry.id, ...current.project])].slice(0, 24),
        }));
      return true;
    } catch (failure) {
      if (!signal.aborted) setError(errorText(failure));
      return false;
    } finally {
      operation.current = false;
      if (!signal.aborted) setSaving(false);
    }
  }

  return {
    account,
    scope,
    latest,
    revisions,
    selected,
    select,
    error,
    ready,
    saving,
    approved: () =>
      approvedAgentMemory(account, scope, key, {
        project: latest.project.filter(({ id }) =>
          selected.project.includes(id),
        ),
        global: latest.global.filter(({ id }) => selected.global.includes(id)),
      }),
    save: (proposal: AgentMemoryProposal) =>
      update('project', (signal) =>
        saveProjectMemory(account, scope, key, proposal, signal),
      ),
    promote: (entry: AgentMemory) =>
      update('global', (signal) =>
        promoteProjectMemory(
          account,
          scope,
          key,
          entry.id,
          entry.revision,
          signal,
        ),
      ),
  };
}

export function AgentMemoryPanel({
  memory,
  confirm,
  busy,
  t,
}: {
  memory: ReturnType<typeof useAgentMemory>;
  confirm: Confirm;
  busy?: boolean;
  t: T;
}) {
  return (
    <>
      {(['project', 'global'] as const).map((scope) => (
        <details key={scope} className="agent-memory">
          <summary>
            {t(
              scope === 'project' ? 'agentProjectMemory' : 'agentGlobalMemory',
            )}
          </summary>
          {memory.latest[scope].length ? (
            <ul className="agent-memory-list">
              {memory.latest[scope].map((entry) => {
                const history = memory.revisions[scope].filter(
                  (prior) =>
                    prior.id === entry.id && prior.revision !== entry.revision,
                );
                return (
                  <li key={entry.id}>
                    <label className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={memory.selected[scope].includes(entry.id)}
                        disabled={busy || memory.saving}
                        onChange={(event) =>
                          memory.select(
                            scope,
                            entry.id,
                            event.currentTarget.checked,
                          )
                        }
                      />
                      <span>{entry.text}</span>
                    </label>
                    {history.length > 0 && (
                      <details>
                        <summary>{t('agentRevisions')}</summary>
                        <ol>
                          {history.map((prior) => (
                            <li key={prior.revision} value={prior.revision}>
                              {prior.text}
                            </li>
                          ))}
                        </ol>
                      </details>
                    )}
                    {scope === 'project' && (
                      <button
                        type="button"
                        className="text-button"
                        disabled={busy || memory.saving}
                        onClick={() =>
                          confirm(
                            `${t('agentPromoteConfirm')} ${entry.text}`,
                            () => {
                              void memory.promote(entry);
                            },
                          )
                        }
                      >
                        {t('agentPromote')}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>{t('agentNoMemory')}</p>
          )}
        </details>
      ))}
      {memory.error && (
        <p className="alert error" role="alert">
          {memory.error}
        </p>
      )}
    </>
  );
}

export function AgentProposals({
  proposals,
  onSave,
  onDismiss,
  disabled,
  t,
}: {
  proposals: AgentMemoryProposal[];
  onSave: (index: number) => void;
  onDismiss: (index: number) => void;
  disabled?: boolean;
  t: T;
}) {
  if (!proposals.length) return null;
  return (
    <section className="agent-proposals" aria-label={t('agentProposals')}>
      <h3>{t('agentProposals')}</h3>
      <ul className="agent-memory-list">
        {proposals.map((proposal, index) => (
          <li key={`${index}:${proposal.text}`}>
            <p>{proposal.text}</p>
            <button
              type="button"
              className="secondary"
              disabled={disabled}
              onClick={() => onSave(index)}
            >
              {t(
                proposal.action === 'revise'
                  ? 'agentSaveRevision'
                  : 'agentSaveMemory',
              )}
            </button>
            <button
              type="button"
              className="text-button"
              disabled={disabled}
              onClick={() => onDismiss(index)}
            >
              {t('assistantDiscard')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
