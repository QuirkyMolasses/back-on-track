import { useState } from 'react';
import { ArrowLeft, Trash2, X } from 'lucide-react';
import type { KnowledgeNote } from '../../../packages/domain/src/knowledge';
import type { AgentScope } from '../../../packages/domain/src/agent-scope';
import { deleteNote, knowledgeOf } from './knowledge';
import { Markdown } from './Markdown';
import { usePrivateVault } from './PrivateVault';
import { errorText, Field, type Confirm, type T } from './ui';

/** The assistant's linked notes: search them, follow their links, correct them. */
export function KnowledgeNotes({
  scope,
  confirm,
  t,
}: {
  scope: AgentScope;
  confirm: Confirm;
  t: T;
}) {
  const list = knowledgeOf(scope);
  const { controller } = usePrivateVault();
  const notes = list.useList(controller);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState('');
  if (!controller) return null;
  const failed = (failure: unknown) => setError(errorText(failure));
  const note = notes.find(({ id }) => id === open);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = notes
    .filter(({ title, text }) =>
      words.every((word) => `${title} ${text}`.toLowerCase().includes(word)),
    )
    .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  const entry = (other: KnowledgeNote, why = '') => (
    <button
      type="button"
      className="text-button"
      onClick={() => setOpen(other.id)}
    >
      <strong>{other.title}</strong>
      {why && <small>{why}</small>}
    </button>
  );
  const links = (note?.links ?? []).flatMap(({ to, why }) => {
    const other = notes.find(({ id }) => id === to);
    return other ? [{ other, why }] : [];
  });
  const back = notes.flatMap((other) =>
    other.links
      .filter(({ to }) => to === note?.id)
      .map(({ why }) => ({ other, why })),
  );
  return (
    <div className="knowledge">
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {note ? (
        <article aria-label={note.title}>
          <button
            type="button"
            className="text-button"
            onClick={() => setOpen(null)}
          >
            <ArrowLeft size={14} /> {t('knowledgeBack')}
          </button>
          <h3>{note.title}</h3>
          <Markdown text={note.text} />
          {links.length + back.length > 0 && <h4>{t('knowledgeLinks')}</h4>}
          <ul>
            {links.map(({ other, why }) => (
              <li key={other.id}>
                {entry(other, why)}
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`${t('knowledgeUnlink')}: ${other.title}`}
                  title={t('knowledgeUnlink')}
                  onClick={() =>
                    list
                      .save(controller, [
                        {
                          ...note,
                          links: note.links.filter(({ to }) => to !== other.id),
                        },
                      ])
                      .catch(failed)
                  }
                >
                  <X size={14} />
                </button>
              </li>
            ))}
            {back.map(({ other, why }) => (
              <li key={`back ${other.id}`}>{entry(other, why)}</li>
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
          <button
            type="button"
            className="secondary"
            onClick={() =>
              confirm(t('knowledgeDeleteConfirm'), () => {
                setOpen(null);
                deleteNote(controller, scope, note.id).catch(failed);
              })
            }
          >
            <Trash2 size={14} /> {t('knowledgeDelete')}
          </button>
        </article>
      ) : (
        <>
          <p className="subtle">{t('knowledgeHint')}</p>
          {notes.length === 0 ? (
            <p>{t('knowledgeEmpty')}</p>
          ) : (
            <>
              <Field label={t('knowledgeSearch')}>
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </Field>
              <p className="subtle" role="status">
                {t('knowledgeCount').replace('{count}', String(shown.length))}
              </p>
              <ul>
                {shown.slice(0, 200).map((other) => (
                  <li key={other.id}>{entry(other)}</li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </div>
  );
}
