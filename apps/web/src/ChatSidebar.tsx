import { externalChatSchema } from '../../../packages/domain/src/external-agent';
import { archivedChat } from '../../../packages/domain/src/external-archive';
import { photosIn } from '../../../packages/domain/src/photos';
import { forgetPhotos } from './photos';
import type { PrivateVaultController } from './private-vault-controller';
import { CHATS_CHANGED, chatsChanged } from './chats-changed';
import { useMemo, useEffect, useState } from 'react';
import {
  Bookmark,
  BookmarkCheck,
  History,
  Loader2,
  PanelLeftClose,
  SquarePen,
  Trash2,
} from 'lucide-react';
import { z } from 'zod';
import {
  assistantChatSchema,
  chatMarkSchema,
  toReadFirst,
  type AssistantChat,
} from '../../../packages/domain/src/assistant-chats';
import type { AgentScope } from '../../../packages/domain/src/agent';
import {
  adoptTurns,
  conversationKey,
  newChat,
  openChat,
  showChat,
  useConversation,
  useOpenChats,
  type OpenChat,
} from './assistant-runs';
import { usePrivateVault } from './PrivateVault';
import { followVault } from './vault-changes';
import { vaultList } from './vault-list';
import { errorText, type Confirm, type T } from './ui';

/** Whether the chat list is open; remembered on this device. */
const CHATS_OPEN = 'back-on-track:assistant-chats-open';
export function chatListOpenByDefault() {
  const stored = localStorage.getItem(CHATS_OPEN);
  if (stored !== null) return stored === 'true';
  return window.matchMedia?.('(min-width: 801px)').matches ?? true;
}
export const rememberChatList = (open: boolean) =>
  localStorage.setItem(CHATS_OPEN, String(open));

/** Deletes a chat, also one from before the external agent became a chat. */
async function deleteChat(vault: PrivateVaultController, chat: AssistantChat) {
  if (chat.scope === 'external')
    await vault.api('/api/external', 'PUT', { deleteChat: chat.id });
  await vault.api('/api/assistant/chats', 'DELETE', { id: chat.id });
  // Its photos on this device go with it.
  await forgetPhotos(
    vault.account,
    chat.turns.flatMap(({ question }) => photosIn(question)),
  ).catch(() => {});
}

const chatMarks = vaultList(
  '/api/assistant/chat-marks',
  'marks',
  chatMarkSchema,
  (mark) => mark,
);

/** The recorded chats, kept current; also those open here. */
export function useSavedChats(t: T) {
  const vault = usePrivateVault().controller;
  const [recorded, setChats] = useState<AssistantChat[] | null>(null);
  const [archive, setArchive] = useState<AssistantChat[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!vault) {
      setError(t('assistantHistoryLocked'));
      return;
    }
    // This device's copy first, so the list appears at once, then the synced
    // list with the chats of other devices.
    const { reload, stop } = followVault(
      vault,
      '/api/assistant/chats',
      (raw, from) => {
        const { chats } = z
          .object({ chats: z.array(assistantChatSchema) })
          .parse(raw);
        setChats(chats);
        // The open chat goes on where another device left it.
        chats.forEach(adoptTurns);
        if (from === 'server') setError('');
      },
      (failure) => setError(errorText(failure)),
    );
    window.addEventListener(CHATS_CHANGED, reload);
    const old = followVault(vault, '/api/external', (raw) =>
      setArchive(
        z
          .object({ chats: z.array(externalChatSchema) })
          .parse(raw)
          .chats.map(archivedChat),
      ),
    );
    return () => {
      stop();
      old.stop();
      window.removeEventListener(CHATS_CHANGED, reload);
    };
  }, [vault, t]);
  const chats = useMemo(() => {
    const known = new Set(recorded?.map(({ id }) => id));
    return (
      recorded &&
      [...recorded, ...archive.filter(({ id }) => !known.has(id))].sort(
        (a, b) => b.updated_at.localeCompare(a.updated_at),
      )
    );
  }, [recorded, archive]);
  return { chats, error, setError };
}

/** The recorded chats for a list: those the user wants to read come first. */
function useListedChats(t: T) {
  const vault = usePrivateVault().controller;
  const { chats, error, setError } = useSavedChats(t);
  const marks = chatMarks.useList(vault);
  const mark = ({ id, toRead }: ListedChat) => {
    if (!vault) return;
    const changedAt = new Date().toISOString();
    chatMarks
      .save(vault, [{ id, toRead: !toRead, changedAt }])
      .catch((failure: unknown) => setError(errorText(failure)));
  };
  return { chats: chats && toReadFirst(chats, marks), mark, error, setError };
}

type ListedChat = AssistantChat & { toRead: boolean };

/** One recorded chat in a list. */
function ChatRow({
  chat,
  detail,
  current,
  disabled,
  onOpen,
  onMark,
  onDelete,
  t,
}: {
  chat: ListedChat;
  detail: string;
  current: boolean;
  disabled?: boolean;
  onOpen: () => void;
  onMark: () => void;
  onDelete: () => void;
  t: T;
}) {
  const title = chat.title || t('assistantHistoryUntitled');
  const mark = t(
    chat.toRead ? 'assistantHistoryUnmark' : 'assistantHistoryMark',
  );
  const Mark = chat.toRead ? BookmarkCheck : Bookmark;
  return (
    <li
      className={
        [current && 'current', chat.toRead && 'to-read']
          .filter(Boolean)
          .join(' ') || undefined
      }
    >
      <button
        type="button"
        className="assistant-history-open"
        disabled={disabled}
        onClick={onOpen}
      >
        <strong>{title}</strong>
        <small>
          {chat.toRead && <b>{t('assistantHistoryToRead')} · </b>}
          {detail}
        </small>
      </button>
      <button
        type="button"
        className="icon-button chat-mark"
        disabled={disabled}
        aria-label={`${mark}: ${title}`}
        title={mark}
        onClick={onMark}
      >
        <Mark size={14} />
      </button>
      <button
        type="button"
        className="icon-button"
        disabled={disabled}
        aria-label={`${t('assistantHistoryDelete')}: ${title}`}
        title={t('assistantHistoryDelete')}
        onClick={onDelete}
      >
        <Trash2 size={14} />
      </button>
    </li>
  );
}

/** Chats at work, and those the recorded ones do not hold (yet). */
function useOpenList(account: string, recorded: AssistantChat[] | null) {
  const open = useOpenChats(account);
  return open.filter(
    ({ chatId, answering }) =>
      answering || !recorded?.some(({ id }) => id === chatId),
  );
}

function OpenChats({
  open,
  current,
  disabled,
  onOpen,
  t,
}: {
  open: OpenChat[];
  current: string;
  disabled?: boolean;
  onOpen: (chat: OpenChat) => void;
  t: T;
}) {
  return open.map((chat) => (
    <li
      key={chat.chatId}
      className={chat.chatId === current ? 'running current' : 'running'}
    >
      <button
        type="button"
        className="assistant-history-open"
        disabled={disabled}
        onClick={() => onOpen(chat)}
      >
        <strong>{chat.title || t('assistantHistoryUntitled')}</strong>
        <small>
          {chat.answering && <Loader2 size={12} className="spin" />}{' '}
          {t(
            chat.answering ? 'assistantChatAnswering' : 'assistantChatUnsaved',
          )}
        </small>
      </button>
    </li>
  ));
}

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
  const { chats: all, mark, error, setError } = useListedChats(t);
  // The external agent's chats are a world of their own.
  const here = (chat: { scope: string }) =>
    (chat.scope === 'external') === (scope === 'external');
  const chats = all?.filter(here) ?? null;
  const open = useOpenList(account, all).filter(here);
  // A chat of a removed workspace opens in the personal one.
  const home = (chat: AssistantChat) =>
    chat.scope === 'personal' ||
    chat.scope === 'external' ||
    scopeNames.has(chat.scope)
      ? chat.scope
      : 'personal';
  const openRecorded = (chat: AssistantChat) => {
    openChat(conversationKey(account, home(chat)), chat);
    onScope(home(chat));
  };
  const remove = (chat: AssistantChat) =>
    confirm(t('assistantHistoryDeleteConfirm'), () => {
      if (!vault) return;
      void deleteChat(vault, chat)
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
      : chat.scope === 'external'
        ? t('externalAgent')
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
      {chats?.length === 0 && !open.length && (
        <p className="subtle">{t('assistantHistoryEmpty')}</p>
      )}
      <ul>
        <OpenChats
          open={open}
          current={current.chatId}
          onOpen={({ scope, chatId }) => {
            showChat(conversationKey(account, scope), chatId);
            onScope(scope);
          }}
          t={t}
        />
        {chats
          ?.filter((chat) => !open.some(({ chatId }) => chatId === chat.id))
          .map((chat) => (
            <ChatRow
              key={chat.id}
              chat={chat}
              detail={`${workspace(chat)} · ${new Date(chat.updated_at).toLocaleDateString()}`}
              current={chat.id === current.chatId}
              onOpen={() => openRecorded(chat)}
              onMark={() => mark(chat)}
              onDelete={() => remove(chat)}
              t={t}
            />
          ))}
      </ul>
    </nav>
  );
}

/** The recorded chats of one project or course, in its own chat view. */
export function WorkspaceChats({
  account,
  scope,
  disabled,
  onOpen,
  t,
  confirm,
}: {
  account: string;
  scope: AgentScope;
  disabled?: boolean;
  /** A chat was opened, e.g. to close the drawer over it. */
  onOpen: () => void;
  t: T;
  confirm: Confirm;
}) {
  const vault = usePrivateVault().controller;
  const key = conversationKey(account, scope);
  const current = useConversation(key);
  const { chats, mark, error, setError } = useListedChats(t);
  const open = useOpenList(account, chats).filter(
    (chat) => chat.scope === scope,
  );
  // Signed-out local use has no history.
  if (!vault) return null;
  const own =
    chats?.filter(
      (chat) =>
        chat.scope === scope && !open.some(({ chatId }) => chatId === chat.id),
    ) ?? [];
  const remove = (chat: AssistantChat) =>
    confirm(t('assistantHistoryDeleteConfirm'), () => {
      deleteChat(vault, chat)
        .then(() => {
          if (chat.id === current.chatId) newChat(key);
          chatsChanged();
        })
        .catch((failure: unknown) => setError(errorText(failure)));
    });
  return (
    <nav className="workspace-chats" aria-label={t('assistantHistoryTitle')}>
      <h2 className="course-learn-section">
        <History size={14} />
        {t('assistantHistoryTitle')}
      </h2>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {chats && !own.length && !open.length && (
        <p className="subtle">{t('assistantHistoryEmpty')}</p>
      )}
      <ul>
        <OpenChats
          open={open}
          current={current.chatId}
          disabled={disabled}
          onOpen={({ chatId }) => {
            showChat(key, chatId);
            onOpen();
          }}
          t={t}
        />
        {own.map((chat) => (
          <ChatRow
            key={chat.id}
            chat={chat}
            detail={new Date(chat.updated_at).toLocaleDateString()}
            current={chat.id === current.chatId}
            disabled={disabled}
            onOpen={() => {
              openChat(key, chat);
              onOpen();
            }}
            onMark={() => mark(chat)}
            onDelete={() => remove(chat)}
            t={t}
          />
        ))}
      </ul>
    </nav>
  );
}
