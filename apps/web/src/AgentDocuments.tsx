import { useEffect, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { AgentScope } from '../../../packages/domain/src/agent';
import {
  listCourseDocuments,
  readCourseDocumentForSend,
  removeCourseDocument,
  saveCourseDocument,
  type CourseDocument,
} from './assistant-store';
import { courseFileTypes, extractCourseDocument } from './course-documents';
import { documentExcerpts } from './course-context';
import { documentPlace } from './document-place';
import { WrittenDocuments } from './WrittenDocuments';
import { errorText, type Confirm, type T } from './ui';

type ScopedDocument = CourseDocument & { scope: 'project' | 'global' };

export function useAgentDocuments(
  account: string,
  scope: AgentScope,
  encryptionKey: CryptoKey,
  confirm: Confirm,
  t: T,
) {
  const documentScope = documentPlace(scope);
  const [documents, setDocuments] = useState<ScopedDocument[]>();
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState<'upload' | 'remove'>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const lifetime = useRef<AbortSignal>(null);
  const working = useRef(false);
  const sourceNumbers = useRef(new Map<string, number>());

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    void Promise.all([
      listCourseDocuments(account, documentScope, encryptionKey),
      scope === 'external'
        ? []
        : listCourseDocuments(account, 'global', encryptionKey),
    ])
      .then(([project, global]) => {
        const saved: ScopedDocument[] = [
          ...project.map((document) => ({
            ...document,
            scope: 'project' as const,
          })),
          ...global.map((document) => ({
            ...document,
            scope: 'global' as const,
          })),
        ];
        if (controller.signal.aborted) return;
        sourceNumbers.current = new Map(
          saved.map(({ id }, index) => [id, index + 1]),
        );
        setDocuments(saved);
        setSelected(project.map(({ id }) => id));
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) setError(errorText(failure));
      });
    return () => controller.abort();
  }, [account, scope, documentScope, encryptionKey, retry]);

  async function run(
    phase: NonNullable<typeof busy>,
    action: (signal: AbortSignal) => Promise<void>,
  ) {
    const signal = lifetime.current;
    if (!signal || signal.aborted || working.current || !documents) return;
    working.current = true;
    setBusy(phase);
    setError('');
    try {
      await action(signal);
    } catch (failure) {
      if (!signal.aborted) setError(errorText(failure));
    } finally {
      working.current = false;
      if (!signal.aborted) setBusy(undefined);
    }
  }

  function upload(files: File[], target: ScopedDocument['scope']) {
    if (!files.length) return;
    void run('upload', async (signal) => {
      const failures = [];
      for (const file of files) {
        try {
          signal.throwIfAborted();
          const text = await extractCourseDocument(file, signal, t);
          const saved = await saveCourseDocument(
            account,
            target === 'global' ? 'global' : documentScope,
            encryptionKey,
            file.name,
            text,
            signal,
            file,
          );
          signal.throwIfAborted();
          sourceNumbers.current.set(saved.id, sourceNumbers.current.size + 1);
          setDocuments((current) => [
            ...(current ?? []),
            { ...saved, scope: target },
          ]);
          if (target === 'project')
            setSelected((current) => [...current, saved.id]);
        } catch (failure) {
          signal.throwIfAborted();
          failures.push(`${file.name} · ${errorText(failure)}`);
        }
      }
      if (failures.length) setError(failures.join('\n'));
    });
  }

  function remove(document: ScopedDocument) {
    confirm(`${t('learnRemoveConfirm')} ${document.name}`, () => {
      void run('remove', async (signal) => {
        await removeCourseDocument(
          account,
          document.scope === 'global' ? 'global' : documentScope,
          document.id,
        );
        signal.throwIfAborted();
        setDocuments((current) =>
          current?.filter(({ id }) => id !== document.id),
        );
        setSelected((current) => current.filter((id) => id !== document.id));
      });
    });
  }

  async function approved(signal: AbortSignal) {
    const sourceNames = new Map<number, string>();
    const sourceIds = new Map<number, string>();
    const excerpts: ReturnType<typeof documentExcerpts> = [];
    const chosen = (documents ?? []).filter((document) =>
      selected.includes(document.id),
    );
    signal.throwIfAborted();
    // Decrypted side by side; excerpts keep the documents' order.
    const texts = await Promise.all(
      chosen.map((document) =>
        readCourseDocumentForSend(
          account,
          document.scope === 'global' ? 'global' : documentScope,
          encryptionKey,
          document.id,
        ),
      ),
    );
    signal.throwIfAborted();
    for (const [index, document] of chosen.entries()) {
      const source = sourceNumbers.current.get(document.id)!;
      sourceNames.set(source, document.name);
      sourceIds.set(source, document.id);
      excerpts.push(...documentExcerpts(texts[index]!, source, document.scope));
    }
    return { excerpts, sourceNames, sourceIds };
  }

  return {
    approved,
    busy,
    documents,
    error,
    scope,
    ready: !!documents,
    remove,
    retry: () => {
      setError('');
      setRetry((current) => current + 1);
    },
    selected,
    setSelected,
    upload,
  };
}

export function AgentDocuments({
  sources,
  disabled,
  t,
}: {
  sources: ReturnType<typeof useAgentDocuments>;
  disabled: boolean;
  t: T;
}) {
  const {
    busy,
    documents,
    error,
    remove,
    retry,
    selected,
    setSelected,
    upload,
  } = sources;
  const uploads = useRef<HTMLInputElement>(null);
  const uploadScope = useRef<ScopedDocument['scope']>('project');
  return (
    <>
      <input
        ref={uploads}
        type="file"
        accept={courseFileTypes}
        multiple
        hidden
        onChange={(event) => {
          upload(
            Array.from(event.currentTarget.files ?? []),
            uploadScope.current,
          );
          event.currentTarget.value = '';
        }}
      />
      {(sources.scope === 'external'
        ? (['project'] as const)
        : (['project', 'global'] as const)
      ).map((target) => (
        <div className="agent-documents" key={target}>
          <h3>
            {t(
              target === 'global'
                ? 'agentGlobalDocuments'
                : 'agentProjectDocuments',
            )}
          </h3>
          <button
            type="button"
            className="secondary course-learn-upload"
            disabled={!documents || disabled || !!busy}
            onClick={() => {
              uploadScope.current = target;
              uploads.current?.click();
            }}
          >
            <Plus size={16} />
            {t(
              target === 'global'
                ? 'agentAddGlobalDocuments'
                : 'learnAddDocuments',
            )}
          </button>
          <ul className="course-learn-files">
            {documents
              ?.filter((document) => document.scope === target)
              .map((document) => (
                <li key={document.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={selected.includes(document.id)}
                      disabled={disabled || !!busy}
                      onChange={(event) => {
                        const checked = event.currentTarget.checked;
                        setSelected((current) =>
                          checked
                            ? [...current, document.id]
                            : current.filter((id) => id !== document.id),
                        );
                      }}
                    />
                    <span>{document.name}</span>
                  </label>
                  <button
                    type="button"
                    className="icon-button"
                    disabled={disabled || !!busy}
                    aria-label={`${t('learnRemoveDocument')} ${document.name}`}
                    onClick={() => remove(document)}
                  >
                    <Trash2 size={15} />
                  </button>
                </li>
              ))}
          </ul>
        </div>
      ))}
      <WrittenDocuments
        scope={sources.scope}
        onSave={(file) => upload([file], 'project')}
        t={t}
      />
      <p>{t('learnFileFormats')}</p>
      {documents?.length === 0 && <p>{t('learnNoDocuments')}</p>}
      {busy && (
        <p role="status">
          {t(busy === 'upload' ? 'learnReading' : 'learnRemoving')}
        </p>
      )}
      {error && (
        <p className="alert error course-learn-error" role="alert">
          {error}
        </p>
      )}
      {!documents && error && (
        <button type="button" className="secondary" onClick={retry}>
          {t('assistantRetry')}
        </button>
      )}
    </>
  );
}
