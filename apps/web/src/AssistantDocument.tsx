import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Copy,
  Download,
  FileText,
  FolderPlus,
  Printer,
} from 'lucide-react';
import {
  documentFileName,
  type AgentDocument,
} from '../../../packages/domain/src/agent-document';
import { Markdown } from './Markdown';
import type { T } from './ui';

/**
 * A document the assistant wrote: shown formatted, and kept as Markdown to
 * download, copy, print (or save as PDF) or add to the workspace documents.
 */
export function AssistantDocumentCard({
  document,
  onSave,
  t,
}: {
  document: AgentDocument;
  /** Adds the document to the active workspace's documents. */
  onSave?: (file: File) => void;
  t: T;
}) {
  const [open, setOpen] = useState(true);
  const [done, setDone] = useState<'copied' | 'saved' | null>(null);
  const [printing, setPrinting] = useState(false);
  const fileName = documentFileName(document.title);

  useEffect(() => {
    if (!printing) return;
    const finish = () => setPrinting(false);
    window.addEventListener('afterprint', finish);
    // The print sheet is in the page now; the browser prints only it.
    const frame = requestAnimationFrame(() => window.print());
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('afterprint', finish);
    };
  }, [printing]);

  const flash = (state: 'copied' | 'saved') => {
    setDone(state);
    setTimeout(() => setDone(null), 2000);
  };
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([document.markdown], { type: 'text/markdown;charset=utf-8' }),
    );
    const link = Object.assign(window.document.createElement('a'), {
      href: url,
      download: fileName,
    });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section className="assistant-document" aria-label={document.title}>
      <header>
        <button
          type="button"
          className="assistant-document-title"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <FileText size={16} />
          <strong>{document.title}</strong>
          <small>{fileName}</small>
        </button>
        <div className="assistant-document-actions">
          <button
            type="button"
            className="course-learn-icon"
            onClick={download}
            aria-label={t('assistantDocumentDownload')}
            title={t('assistantDocumentDownload')}
          >
            <Download size={16} />
          </button>
          <button
            type="button"
            className="course-learn-icon"
            onClick={() =>
              void navigator.clipboard
                .writeText(document.markdown)
                .then(() => flash('copied'))
            }
            aria-label={t('assistantDocumentCopy')}
            title={t('assistantDocumentCopy')}
          >
            {done === 'copied' ? <Check size={16} /> : <Copy size={16} />}
          </button>
          <button
            type="button"
            className="course-learn-icon"
            onClick={() => setPrinting(true)}
            aria-label={t('assistantDocumentPrint')}
            title={t('assistantDocumentPrint')}
          >
            <Printer size={16} />
          </button>
          {onSave && (
            <button
              type="button"
              className="course-learn-icon"
              onClick={() => {
                onSave(
                  new File([document.markdown], fileName, {
                    type: 'text/markdown',
                  }),
                );
                flash('saved');
              }}
              aria-label={t('assistantDocumentSave')}
              title={t('assistantDocumentSave')}
            >
              {done === 'saved' ? (
                <Check size={16} />
              ) : (
                <FolderPlus size={16} />
              )}
            </button>
          )}
        </div>
      </header>
      {open && (
        <div className="assistant-document-body">
          <Markdown text={document.markdown} />
        </div>
      )}
      {printing &&
        createPortal(
          <article className="print-sheet">
            <Markdown text={document.markdown} />
          </article>,
          window.document.body,
        )}
    </section>
  );
}
