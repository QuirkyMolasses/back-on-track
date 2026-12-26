import { useEffect, useRef, useState } from 'react';
import {
  memoryPlaceSchema,
  type AgentMemoryMove,
  type AgentMemoryProposal,
  type AgentScope,
  type MemoryPlace,
} from '../../../packages/domain/src/agent';
import {
  approvedAgentMemory,
  rankMemory,
  latestAgentMemory,
  listAgentMemory,
  moveAgentMemory,
  onAgentMemory,
  undoMemoryMove,
  promoteProjectMemory,
  saveProjectMemory,
  type AgentMemory,
  type MemoryUndo,
} from './agent-memory';
import { errorText, type Confirm, type T } from './ui';

type Scope = 'project' | 'global';
/** A move the assistant made, kept with the answer to undo it. */
export type MovedMemory = AgentMemoryMove & { undo: MemoryUndo };
type MemorySet = Record<Scope, AgentMemory[]>;

export function useAgentMemory(
  account: string,
  scope: AgentScope,
  key: CryptoKey,
  /** Other places whose memories this chat may read and sort. */
  others: string[] = [],
) {
  const [revisions, setRevisions] = useState<MemorySet>({
    project: [],
    global: [],
  });
  const [selected, setSelected] = useState<Record<Scope, string[]>>({
    project: [],
    global: [],
  });
  const [elsewhere, setElsewhere] = useState<
    (AgentMemory & { place: MemoryPlace })[]
  >([]);
  // A new list on every render, but only its content matters.
  const otherPlaces = others.join('\n');
  /** What the user unticked in this chat; it is not sent in any way. */
  const unticked = useRef(new Set<string>());
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const operation = useRef(false);
  const lifetime = useRef<AbortSignal>(null);
  const loading = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    const seen: Record<Scope, Set<string>> = {
      project: new Set(),
      global: new Set(),
    };
    let newest = 0;
    const load = () => {
      const read = ++newest;
      loading.current = Promise.all([
        listAgentMemory(account, scope, key),
        scope === 'external' ? [] : listAgentMemory(account, 'global', key),
        Promise.all(
          otherPlaces
            .split('\n')
            .filter(Boolean)
            .map(async (id) => {
              const place = memoryPlaceSchema.parse(id);
              return latestAgentMemory(
                await listAgentMemory(account, place, key),
              ).map((entry) => ({ ...entry, place }));
            }),
        ),
      ])
        .then(([project, global, rest]) => {
          if (controller.signal.aborted || read !== newest) return;
          const entries = { project, global };
          const added = { project: [] as string[], global: [] as string[] };
          for (const kind of ['project', 'global'] as const) {
            const ids = latestAgentMemory(entries[kind]).map(({ id }) => id);
            added[kind] = ids.filter((id) => !seen[kind].has(id));
            // One that left and comes back counts as new again.
            seen[kind] = new Set(ids);
          }
          setRevisions(entries);
          setElsewhere(rest.flat());
          // New entries are used at once; what was unticked stays unticked.
          setSelected((current) => {
            const choose = (kind: Scope) =>
              [...new Set([...added[kind], ...current[kind]])]
                .filter((id) => entries[kind].some((entry) => entry.id === id))
                .slice(0, 24);
            return { project: choose('project'), global: choose('global') };
          });
          setReady(true);
        })
        .catch((failure: unknown) => {
          if (!controller.signal.aborted) setError(errorText(failure));
        });
    };
    load();
    // Also what an answer moved that was asked for on another page.
    const stop = onAgentMemory(load);
    return () => {
      stop();
      controller.abort();
    };
  }, [account, key, scope, otherPlaces]);

  const latest = {
    project: latestAgentMemory(revisions.project),
    global: latestAgentMemory(revisions.global),
  };

  function select(kind: Scope, id: string, checked: boolean) {
    if (checked) unticked.current.delete(id);
    else unticked.current.add(id);
    setSelected((current) => ({
      ...current,
      [kind]: checked
        ? [...current[kind], id].slice(0, 24)
        : current[kind].filter((value) => value !== id),
    }));
  }

  /** The list follows through onAgentMemory. */
  async function update(action: (signal: AbortSignal) => Promise<unknown>) {
    const signal = lifetime.current;
    if (!signal || signal.aborted || operation.current) return false;
    operation.current = true;
    setSaving(true);
    setError('');
    try {
      await action(signal);
      // The next question already knows the change.
      await loading.current;
      return !signal.aborted;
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
    elsewhere,
    /**
     * Everything this chat may reach that is not sent as its own memory, best
     * match first; what was unticked stays out.
     */
    reachable: (question: string) => {
      const beyond = (kind: Scope, place: MemoryPlace) =>
        latest[kind]
          .filter(
            ({ id }) =>
              !selected[kind].includes(id) && !unticked.current.has(id),
          )
          .map((entry) => ({ ...entry, place }));
      return rankMemory(
        [
          ...elsewhere,
          ...beyond('global', 'global'),
          ...beyond('project', scope),
        ],
        question,
      );
    },
    save: (proposal: AgentMemoryProposal) =>
      update((signal) =>
        saveProjectMemory(account, scope, key, proposal, signal),
      ),
    promote: (entry: AgentMemory) =>
      update((signal) =>
        promoteProjectMemory(
          account,
          scope,
          key,
          entry.id,
          entry.revision,
          signal,
        ),
      ),
    /** Between this workspace and global memory. */
    move: ({ id, revision }: AgentMemory, from: Scope) =>
      update(() =>
        moveAgentMemory(account, key, {
          ...{ id, revision },
          ...(from === 'project'
            ? { from: scope, to: 'global' as const }
            : { from: 'global' as const, to: scope }),
        }),
      ),
    moveToGlobal: ({ id, revision }: AgentMemory, from: MemoryPlace) =>
      update(() =>
        moveAgentMemory(account, key, { id, revision, from, to: 'global' }),
      ),
    undo: (move: MovedMemory) =>
      update(() => undoMemoryMove(account, move, move.undo)),
  };
}

export function AgentMemoryPanel({
  memory,
  placeName,
  confirm,
  busy,
  t,
}: {
  memory: ReturnType<typeof useAgentMemory>;
  /** Names the projects and courses of memory.elsewhere. */
  placeName?: (place: MemoryPlace) => string;
  confirm: Confirm;
  busy?: boolean;
  t: T;
}) {
  return (
    <>
      {(memory.scope === 'external'
        ? (['project'] as const)
        : memory.scope !== 'personal'
          ? (['project', 'global'] as const)
          : memory.latest.project.length
            ? (['global', 'project'] as const)
            : (['global'] as const)
      ).map((scope) => (
        <details key={scope} className="agent-memory">
          <summary>
            {t(
              scope === 'global'
                ? 'agentGlobalMemory'
                : memory.scope === 'personal' || memory.scope === 'external'
                  ? 'agentPersonalMemory'
                  : 'agentProjectMemory',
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
                    {/* The general assistant's memory is the global one. */}
                    {(scope === 'project' || memory.scope !== 'personal') && (
                      <button
                        type="button"
                        className="text-button"
                        disabled={busy || memory.saving}
                        onClick={() => void memory.move(entry, scope)}
                      >
                        {t(
                          scope === 'project'
                            ? 'agentMoveGlobal'
                            : 'agentMoveHere',
                        )}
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
      {placeName && memory.elsewhere.length > 0 && (
        <details className="agent-memory">
          <summary>{t('agentOtherMemory')}</summary>
          <ul className="agent-memory-list">
            {memory.elsewhere.map((entry) => (
              <li key={`${entry.place}/${entry.id}`}>
                <small>{placeName(entry.place)}</small>
                <p>{entry.text}</p>
                <button
                  type="button"
                  className="text-button"
                  disabled={busy || memory.saving}
                  onClick={() => void memory.moveToGlobal(entry, entry.place)}
                >
                  {t('agentMoveGlobal')}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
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
  placeName,
  t,
}: {
  /** Names the place of a proposal for another workspace or global. */
  placeName?: (place: MemoryPlace) => string;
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
              {proposal.to && proposal.action === 'create'
                ? t('agentSaveTo').replace(
                    '{place}',
                    () => placeName?.(proposal.to!) ?? proposal.to!,
                  )
                : t(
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

/** What the assistant put somewhere else with its last answer. */
export function MovedMemories({
  moves,
  placeName,
  onUndo,
  disabled,
  t,
}: {
  moves: MovedMemory[];
  placeName: (place: MemoryPlace) => string;
  onUndo: (move: MovedMemory) => void;
  disabled?: boolean;
  t: T;
}) {
  if (!moves.length) return null;
  return (
    <section className="agent-proposals" aria-label={t('agentMoved')}>
      <h3>{t('agentMoved')}</h3>
      <ul className="agent-memory-list">
        {moves.map((move) => (
          <li key={move.id}>
            <p>{move.text}</p>
            <small>
              {placeName(move.from)} → {placeName(move.to)}
            </small>{' '}
            <button
              type="button"
              className="text-button"
              disabled={disabled}
              onClick={() => onUndo(move)}
            >
              {t('agentMoveUndo')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
