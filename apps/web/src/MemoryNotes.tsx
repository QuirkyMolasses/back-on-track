import { useState } from 'react';
import { ArrowLeft, Pencil, Trash2, X } from 'lucide-react';
import {
  checkMemory,
  isBeginning,
  MEMORY,
  type MemoryNote,
} from '../../../packages/domain/src/memory';
import type { AgentScope } from '../../../packages/domain/src/agent-scope';
import { Markdown } from './Markdown';
import { deleteNote, memoryList, useMemoryNotes } from './memory';
import { usePrivateVault } from './PrivateVault';
import { errorText, Field, type Confirm, type T } from './ui';

/** The assistant's memory: search it, follow its links, correct it. */
export function MemoryNotes({
  scope,
  placeName,
  onTidy,
  confirm,
  t,
}: {
  scope: AgentScope;
  placeName: (place: string) => string;
  /** Asks the assistant to go through all notes. */
  onTidy: () => void;
  confirm: Confirm;
  t: T;
}) {
  const { controller } = usePrivateVault();
  const notes = useMemoryNotes(controller, scope);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ title: string; text: string } | null>(
    null,
  );
  const [error, setError] = useState('');
  if (!controller) return null;
  const failed = (failure: unknown) => setError(errorText(failure));
  const show = (id: string | null) => {
    setOpen(id);
    setDraft(null);
    setError('');
  };
  const note = notes.find(({ id }) => id === open);
  const byId = new Map(notes.map((other) => [other.id, other]));
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = notes
    .filter(({ title, text, aliases }) => {
      const all = `${title} ${text} ${aliases.join(' ')}`.toLowerCase();
      return words.every((word) => all.includes(word));
    })
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) ||
        b.savedAt.localeCompare(a.savedAt),
    );
  const problems = checkMemory(notes, (id) => byId.has(id)).errors.length;
  /** What was written before stays among the earlier versions. */
  const rewrite = (old: MemoryNote, title: string, text: string) => {
    const now = new Date().toISOString();
    setDraft(null);
    memoryList
      .save(controller, [
        {
          ...old,
          ...{ title, text, savedAt: now, reviewedAt: now },
          versions: [
            { title: old.title, text: old.text, savedAt: old.savedAt },
            ...old.versions,
          ].slice(0, MEMORY.versions),
        },
      ])
      .catch(failed);
  };
  const entry = (other: MemoryNote, why: string) => (
    <button
      type="button"
      className="text-button"
      onClick={() => show(other.id)}
    >
      <strong>{other.title}</strong>
      <small>{why}</small>
    </button>
  );
  const about = (other: MemoryNote) =>
    [
      other.type,
      placeName(other.place),
      other.status === 'replaced' && t('memoryReplaced'),
    ]
      .filter(Boolean)
      .join(' · ');
  const back = notes.flatMap((other) =>
    other.links
      .filter(({ to }) => to === note?.id)
      .map((link) => ({ other, link })),
  );
  const alert = error && (
    <p className="alert error" role="alert">
      {error}
    </p>
  );
  if (note)
    return (
      <div className="knowledge">
        {alert}
        <article aria-label={note.title}>
          <button
            type="button"
            className="text-button"
            onClick={() => show(null)}
          >
            <ArrowLeft size={14} /> {t('knowledgeBack')}
          </button>
          {draft ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                rewrite(note, draft.title.trim(), draft.text.trim());
              }}
            >
              <Field label={t('memoryNoteTitle')}>
                <input
                  required
                  maxLength={MEMORY.title}
                  value={draft.title}
                  onChange={(event) =>
                    setDraft({ ...draft, title: event.target.value })
                  }
                />
              </Field>
              <Field label={t('memoryNoteText')}>
                <textarea
                  required
                  rows={12}
                  maxLength={MEMORY.text}
                  value={draft.text}
                  onChange={(event) =>
                    setDraft({ ...draft, text: event.target.value })
                  }
                />
              </Field>
              <button
                type="submit"
                disabled={!draft.title.trim() || !draft.text.trim()}
              >
                {t('memorySave')}
              </button>{' '}
              <button
                type="button"
                className="secondary"
                onClick={() => setDraft(null)}
              >
                {t('cancel')}
              </button>
            </form>
          ) : (
            <>
              <h3>{note.title}</h3>
              <p className="subtle">{about(note)}</p>
              <Markdown text={note.text} />
            </>
          )}
          {note.links.length + back.length > 0 && (
            <h4>{t('knowledgeLinks')}</h4>
          )}
          <ul>
            {note.links.flatMap(({ to, relation, why }) => {
              const other = byId.get(to);
              return other
                ? [
                    <li key={to}>
                      {entry(other, `→ ${relation}: ${why}`)}
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`${t('knowledgeUnlink')}: ${other.title}`}
                        title={t('knowledgeUnlink')}
                        onClick={() =>
                          memoryList
                            .save(controller, [
                              {
                                ...note,
                                links: note.links.filter(
                                  (link) => link.to !== to,
                                ),
                              },
                            ])
                            .catch(failed)
                        }
                      >
                        <X size={14} />
                      </button>
                    </li>,
                  ]
                : [];
            })}
            {back.map(({ other, link }) => (
              <li key={`back ${other.id}`}>
                {entry(other, `← ${link.relation}: ${link.why}`)}
              </li>
            ))}
          </ul>
          {note.sources
            .filter((url) => /^https?:\/\//i.test(url))
            .map((url) => (
              <p key={url}>
                <a href={url} target="_blank" rel="noopener noreferrer">
                  {url}
                </a>
              </p>
            ))}
          {note.versions.length > 0 && (
            <details>
              <summary>{t('memoryVersions')}</summary>
              <ul>
                {note.versions.map((version) => (
                  <li key={version.savedAt}>
                    <div>
                      <strong>{version.title}</strong>
                      <Markdown text={version.text} />
                      <button
                        type="button"
                        className="text-button"
                        onClick={() =>
                          rewrite(note, version.title, version.text)
                        }
                      >
                        {t('memoryRestore')}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {!draft && (
            <button
              type="button"
              className="secondary"
              onClick={() => setDraft({ title: note.title, text: note.text })}
            >
              <Pencil size={14} /> {t('memoryEdit')}
            </button>
          )}{' '}
          <button
            type="button"
            className="secondary"
            onClick={() =>
              confirm(
                t(
                  isBeginning(note.id)
                    ? 'memoryResetConfirm'
                    : 'knowledgeDeleteConfirm',
                ),
                () => {
                  show(null);
                  deleteNote(controller, note.id).catch(failed);
                },
              )
            }
          >
            <Trash2 size={14} />{' '}
            {t(isBeginning(note.id) ? 'memoryReset' : 'knowledgeDelete')}
          </button>
        </article>
      </div>
    );
  return (
    <div className="knowledge">
      {alert}
      <p className="subtle">{t('knowledgeHint')}</p>
      <Field label={t('knowledgeSearch')}>
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </Field>
      <p className="subtle" role="status">
        {t('knowledgeCount').replace('{count}', String(shown.length))}
        {problems > 0 &&
          ` · ${t('memoryProblems').replace('{count}', String(problems))}`}
      </p>
      <button type="button" className="secondary" onClick={onTidy}>
        {t('memoryTidy')}
      </button>
      <ul>
        {shown.slice(0, 200).map((other) => (
          <li key={other.id}>{entry(other, about(other))}</li>
        ))}
      </ul>
    </div>
  );
}
