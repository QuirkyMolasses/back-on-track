import { useEffect, useState } from 'react';
import { Loader2, PanelLeftClose, SquarePen, Trash2 } from 'lucide-react';
import { z } from 'zod';
import {
  assistantChatSchema,
  chatTitle,
  type AssistantChat,
} from '../../../packages/domain/src/assistant-chats';
import type { AgentScope } from '../../../packages/domain/src/agent';
import {
  conversationKey,
  newChat,
  openChat,
  showChat,
  useConversation,
  useRunningChats,
} from './assistant-runs';
import { usePrivateVault } from './PrivateVault';
import { errorText, type Confirm, type T } from './ui';

/** Sent when a chat was saved or deleted, so the list reads it again. */
export const CHATS_CHANGED = 'back-on-track:assistant-chats-changed';
export const chatsChanged = () =>
  window.dispatchEvent(new Event(CHATS_CHANGED));

/** Whether the chat list is open; remembered on this device. */
const CHATS_OPEN = 'back-on-track:assistant-chats-open';
export function chatListOpenByDefault() {
  const stored = localStorage.getItem(CHATS_OPEN);
  if (stored !== null) return stored === 'true';
  return window.matchMedia?.('(min-width: 801px)').matches ?? true;
}
export const rememberChatList = (open: boolean) =>
  localStorage.setItem(CHATS_OPEN, String(open));

/**
 * The recorded chats of every workspace, newest first, beside the assistant.
 * Opening a chat from another workspace switches to that workspace.
 */
export function ChatSidebar({
  account,
  scope,
  scopeNames,
  onScope,
  onClose,
  t,
  confirm,
}: {
  account: string;
  scope: AgentScope;
  /** Names of the workspaces that still exist, by scope. */
  scopeNames: Map<string, string>;
  onScope: (scope: string) => void;
  onClose: () => void;
  t: T;
  confirm: Confirm;
}) {
  const vault = usePrivateVault().controller;
  const current = useConversation(conversationKey(account, scope));
  const running = useRunningChats(account);
  const [chats, setChats] = useState<AssistantChat[] | null>(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const reload = () => setVersion((v) => v + 1);
    window.addEventListener(CHATS_CHANGED, reload);
    return () => window.removeEventListener(CHATS_CHANGED, reload);
  }, []);
  useEffect(() => {
    if (!vault) {
      setError(t('assistantHistoryLocked'));
      return;
    }
    let alive = true;
    let synced = false;
    const show = (raw: unknown) =>
      setChats(
        z.object({ chats: z.array(assistantChatSchema) }).parse(raw).chats,
      );
    // This device's copy first, so the list appears at once…
    vault
      .peek('/api/assistant/chats')
      .then((raw) => {
        if (alive && !synced) show(raw);
      })
      .catch(() => {});
    // …then the synced list, with chats from other devices.
    vault
      .api('/api/assistant/chats', 'GET')
      .then((raw) => {
        if (!alive) return;
        synced = true;
        setError('');
        show(raw);
      })
      .catch((failure: unknown) => {
        if (alive) setError(errorText(failure));
      });
    return () => {
      alive = false;
    };
  }, [vault, version, t]);

  // A chat of a removed workspace opens in the personal one.
  const home = (chat: AssistantChat) =>
    chat.scope === 'personal' || scopeNames.has(chat.scope)
      ? chat.scope
      : 'personal';
  const open = (chat: AssistantChat) => {
    openChat(conversationKey(account, home(chat)), chat);
    onScope(home(chat));
  };
  const remove = (chat: AssistantChat) =>
    confirm(t('assistantHistoryDeleteConfirm'), () => {
      void vault
        ?.api('/api/assistant/chats', 'DELETE', { id: chat.id })
        .then(() => {
          const key = conversationKey(account, home(chat));
          if (chat.id === current.chatId) newChat(key);
          chatsChanged();
        })
        .catch((failure: unknown) => setError(errorText(failure)));
    });
  const workspace = (chat: AssistantChat) =>
    chat.scope === 'personal'
      ? t('agentPersonal')
      : (scopeNames.get(chat.scope) ?? t('assistantChatsRemovedWorkspace'));

  return (
    <nav className="assistant-chats" aria-label={t('assistantHistoryTitle')}>
      <div className="assistant-chats-top">
        <h2>{t('assistantHistoryTitle')}</h2>
        <button
          type="button"
          className="course-learn-icon"
          onClick={() => newChat(conversationKey(account, scope))}
          aria-label={t('learnNewChat')}
          title={t('learnNewChat')}
        >
          <SquarePen size={16} />
        </button>
        <button
          type="button"
          className="course-learn-icon"
          onClick={onClose}
          aria-label={t('assistantChatsHide')}
          title={t('assistantChatsHide')}
        >
          <PanelLeftClose size={17} />
        </button>
      </div>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {chats === null && !error && <p role="status">…</p>}
      {chats?.length === 0 && (
        <p className="subtle">{t('assistantHistoryEmpty')}</p>
      )}
      <ul>
        {running.map((item) => {
          const itemScope = item.key.slice(account.length + 1);
          return (
            <li key={item.chatId} className="running">
              <button
                type="button"
                className="assistant-history-open"
                onClick={() => {
                  showChat(item.key, item.chatId);
                  onScope(itemScope);
                }}
              >
                <strong>
                  {chatTitle(item.question) || t('assistantHistoryUntitled')}
                </strong>
                <small>
                  <Loader2 size={12} className="spin" />{' '}
                  {t('assistantChatAnswering')}
                </small>
              </button>
            </li>
          );
        })}
        {chats
          ?.filter((chat) => !running.some(({ chatId }) => chatId === chat.id))
          .map((chat) => (
            <li
              key={chat.id}
              className={chat.id === current.chatId ? 'current' : undefined}
            >
              <button
                type="button"
                className="assistant-history-open"
                onClick={() => open(chat)}
              >
                <strong>{chat.title || t('assistantHistoryUntitled')}</strong>
                <small>
                  {workspace(chat)} ·{' '}
                  {new Date(chat.updated_at).toLocaleDateString()}
                </small>
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label={t('assistantHistoryDelete')}
                title={t('assistantHistoryDelete')}
                onClick={() => remove(chat)}
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
      </ul>
    </nav>
  );
}
