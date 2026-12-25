import { useState } from 'react';
import { FileText } from 'lucide-react';
import type { AgentDocument } from '../../../packages/domain/src/agent-document';
import type { AgentScope } from '../../../packages/domain/src/agent';
import { AssistantDocumentCard } from './AssistantDocument';
import { useSavedChats } from './ChatSidebar';
import { runList } from './daily-routines';
import { usePrivateVault } from './PrivateVault';
import { Modal, type T } from './ui';

/**
 * Every document the assistant wrote in this workspace's chats and goal
 * sessions, newest first, so none is lost when its chat moves on. The general
 * assistant shows those of all workspaces.
 */
export function WrittenDocuments({
  scope,
  onSave,
  t,
}: {
  scope: AgentScope;
  onSave: (file: File) => void;
  t: T;
}) {
  const { controller } = usePrivateVault();
  const { chats } = useSavedChats(t);
  const runs = runList.useList(controller);
  const [shown, setShown] = useState<AgentDocument | null>(null);
  const here = (place: string) => scope === 'personal' || place === scope;
  const written = [
    ...(chats ?? [])
      .filter((chat) => here(chat.scope))
      .flatMap((chat) =>
        chat.turns.flatMap(({ at, document }) =>
          document ? [{ at, document }] : [],
        ),
      ),
    ...runs.flatMap(({ projectId, ranAt, goal }) =>
      goal?.document && here(`project:${projectId}`)
        ? [{ at: ranAt, document: goal.document }]
        : [],
    ),
  ].sort((a, b) => b.at.localeCompare(a.at));
  if (!written.length) return null;
  return (
    <div className="agent-documents">
      <h3>{t('writtenDocuments')}</h3>
      <ul className="course-learn-files written-documents">
        {written.map(({ at, document }) => (
          <li key={`${at} ${document.title}`}>
            <button
              type="button"
              className="text-button"
              onClick={() => setShown(document)}
            >
              <FileText size={14} />
              <span>{document.title}</span>
              <small>{new Date(at).toLocaleDateString()}</small>
            </button>
          </li>
        ))}
      </ul>
      {shown && (
        <Modal title={shown.title} onClose={() => setShown(null)}>
          <AssistantDocumentCard document={shown} onSave={onSave} t={t} />
        </Modal>
      )}
    </div>
  );
}
