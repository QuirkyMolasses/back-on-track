// Assistant conversations that outlive the Assistant page. A question keeps
// running when the user switches to another page or scope; the finished
// turn is recorded in the encrypted chat history and, if the user is
// elsewhere, announced in the app and as a system notification.
import { useSyncExternalStore } from 'react';
import type { AgentMemoryProposal } from '../../../packages/domain/src/agent';
import type { AgentDocument } from '../../../packages/domain/src/agent-document';
import type { ProjectProposal } from '../../../packages/domain/src/agent-plans';
import {
  chatTitle,
  type AssistantChat,
} from '../../../packages/domain/src/assistant-chats';
import { errorText } from './ui';

export type Turn = {
  question: string;
  at: string;
  reply: {
    text: string;
    audio: Blob | null;
    sources: string[];
    /** A document the assistant wrote with this answer. */
    document?: AgentDocument;
    /** A project the assistant offered, and what the user did with it. */
    project?: ProjectProposal;
    projectStatus?: 'created' | 'dismissed';
    /** Follow-up questions asked with this answer. */
    questions?: { id: string; text: string }[];
  };
};
export type RunPhase =
  'idle' | 'transcribing' | 'reading' | 'searching' | 'sending' | 'waiting';
export type Conversation = {
  chatId: string;
  createdAt: string;
  turns: Turn[];
  /** The question being answered and the reply so far, while it streams. */
  draft: { question: string; text: string } | null;
  phase: RunPhase;
  error: string;
  proposals: AgentMemoryProposal[];
  /** Input of a failed run, handed back to the composer once. */
  failed: {
    question: string | null;
    recording: Blob | null;
    /** The question came from a recording (its transcript). */
    spoken: boolean;
  } | null;
};
export type Notice = { key: string; scopeName: string; ok: boolean };

const conversations = new Map<string, Conversation>();
const runs = new Map<string, AbortController>();
let notices: Notice[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const conversationKey = (account: string, scope: string) =>
  `${account}|${scope}`;

function fresh(): Conversation {
  return {
    chatId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    turns: [],
    draft: null,
    phase: 'idle',
    error: '',
    proposals: [],
    failed: null,
  };
}
export function conversation(key: string) {
  let current = conversations.get(key);
  if (!current) {
    current = fresh();
    conversations.set(key, current);
  }
  return current;
}
export function updateConversation(
  key: string,
  change:
    Partial<Conversation> | ((current: Conversation) => Partial<Conversation>),
) {
  const current = conversation(key);
  conversations.set(key, {
    ...current,
    ...(typeof change === 'function' ? change(current) : change),
  });
  emit();
}
export function useConversation(key: string) {
  return useSyncExternalStore(subscribe, () => conversation(key));
}

/** Starts an empty chat; refused while a question is being answered. */
export function newChat(key: string) {
  if (runs.has(key)) return;
  conversations.set(key, fresh());
  emit();
}
/** Shows a recorded chat; new questions continue it. */
export function openChat(key: string, chat: AssistantChat) {
  if (runs.has(key)) return;
  conversations.set(key, {
    ...fresh(),
    chatId: chat.id,
    createdAt: chat.created_at,
    turns: chat.turns.map((turn) => ({
      question: turn.question,
      at: turn.at,
      reply: {
        text: turn.answer,
        audio: null,
        sources: turn.sources,
        ...(turn.document && { document: turn.document }),
        ...(turn.project && { project: turn.project }),
        ...(turn.projectStatus && { projectStatus: turn.projectStatus }),
        ...(turn.questions && { questions: turn.questions }),
      },
    })),
  });
  emit();
}

/** The chat as it is recorded (spoken audio is not kept). */
export function chatRecord(
  scope: AssistantChat['scope'],
  current: Conversation,
): AssistantChat {
  return {
    id: current.chatId,
    scope,
    title: chatTitle(current.turns[0]?.question ?? ''),
    created_at: current.createdAt,
    updated_at: current.turns.at(-1)?.at ?? current.createdAt,
    turns: current.turns.slice(-100).map((turn) => ({
      question: turn.question,
      answer: turn.reply.text,
      sources: turn.reply.sources,
      at: turn.at,
      ...(turn.reply.document && { document: turn.reply.document }),
      ...(turn.reply.project && { project: turn.reply.project }),
      ...(turn.reply.projectStatus && {
        projectStatus: turn.reply.projectStatus,
      }),
      ...(turn.reply.questions?.length && {
        questions: turn.reply.questions,
      }),
    })),
  };
}

export type RunProgress = {
  phase: (phase: RunPhase) => void;
  draft: (question: string, text: string) => void;
};
export type RunResult = {
  question: string;
  answer: string;
  sources: string[];
  proposals: AgentMemoryProposal[];
  document?: AgentDocument;
  project?: ProjectProposal;
  questions?: { id: string; text: string }[];
};

/**
 * Answers one question. The run belongs to this module, not to a page, so
 * leaving the Assistant does not stop it; only lock or sign-out does.
 */
export async function runTurn(
  key: string,
  options: {
    /** Typed question, or null while a recording is still to be transcribed. */
    question: string | null;
    recording: Blob | null;
    scopeName: string;
    work: (signal: AbortSignal, progress: RunProgress) => Promise<RunResult>;
    /** Records the updated chat in the encrypted history. */
    record: (current: Conversation) => Promise<void>;
  },
) {
  if (runs.has(key)) return;
  const controller = new AbortController();
  runs.set(key, controller);
  let question = options.question;
  updateConversation(key, {
    phase: options.recording ? 'transcribing' : 'sending',
    error: '',
    failed: null,
    draft: question === null ? null : { question, text: '' },
  });
  const progress: RunProgress = {
    phase: (phase) => {
      if (!controller.signal.aborted) updateConversation(key, { phase });
    },
    draft: (asked, text) => {
      question = asked;
      if (!controller.signal.aborted)
        updateConversation(key, { draft: { question: asked, text } });
    },
  };
  try {
    const result = await options.work(controller.signal, progress);
    controller.signal.throwIfAborted();
    updateConversation(key, (current) => ({
      turns: [
        ...current.turns,
        {
          question: result.question,
          at: new Date().toISOString(),
          reply: {
            text: result.answer,
            audio: null,
            sources: result.sources,
            ...(result.document && { document: result.document }),
            ...(result.project && { project: result.project }),
            ...(result.questions?.length && { questions: result.questions }),
          },
        },
      ],
      proposals: result.proposals,
    }));
    try {
      await options.record(conversation(key));
    } catch (failure) {
      updateConversation(key, {
        error: `The answer could not be saved to your encrypted chat history: ${errorText(failure)}`,
      });
    }
    announce(key, options.scopeName, true);
  } catch (failure) {
    if (controller.signal.aborted) return;
    updateConversation(key, {
      error: errorText(failure),
      failed: {
        question,
        recording: question === null ? options.recording : null,
        spoken: options.recording !== null,
      },
    });
    announce(key, options.scopeName, false);
  } finally {
    if (runs.get(key) === controller) runs.delete(key);
    if (!controller.signal.aborted)
      updateConversation(key, { draft: null, phase: 'idle' });
  }
}

/** Stops every run of an account and forgets its conversations (on lock). */
export function closeConversations(account: string) {
  for (const [key, controller] of runs)
    if (key.startsWith(`${account}|`)) {
      controller.abort();
      runs.delete(key);
    }
  for (const key of conversations.keys())
    if (key.startsWith(`${account}|`)) conversations.delete(key);
  notices = notices.filter(({ key }) => !key.startsWith(`${account}|`));
  emit();
}

// The conversation on screen (Assistant page open, tab visible) needs no
// announcement; answers in other workspaces or pages do.
let showing: string | null = null;
export function showConversation(key: string | null) {
  showing = key;
  if (key && notices.some((notice) => notice.key === key)) {
    notices = notices.filter((notice) => notice.key !== key);
    emit();
  }
}
function announce(key: string, scopeName: string, ok: boolean) {
  const visible =
    typeof document === 'undefined' || document.visibilityState === 'visible';
  if (showing === key && visible) return;
  if (showing !== key)
    notices = [
      ...notices.filter((notice) => notice.key !== key),
      { key, scopeName, ok },
    ];
  emit();
  void systemNotification(ok);
}
/** Finished answers the user has not seen yet. */
export const assistantNotices = () => notices;
export function useAssistantNotices() {
  return useSyncExternalStore(subscribe, assistantNotices);
}
export function dismissAssistantNotices() {
  notices = [];
  emit();
}

/**
 * Asks once, when the user sends a question, whether finished answers may
 * show a system notification.
 */
export function askNotificationPermission() {
  if (typeof Notification === 'undefined') return;
  if (Notification.permission === 'default')
    void Notification.requestPermission().catch(() => {});
}
/** A generic system notification: answers stay inside the app. */
async function systemNotification(ok: boolean) {
  if (
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted'
  )
    return;
  const title = 'Back on Track';
  const options: NotificationOptions = {
    body: ok
      ? 'Your assistant answer is ready.'
      : 'The assistant could not answer. Open it to try again.',
    tag: 'assistant-answer',
    icon: '/icons/icon-192.png',
    data: { url: '/#assistant' },
  };
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    if (registration) await registration.showNotification(title, options);
    else new Notification(title, options);
  } catch {
    // Notifications are a convenience; the in-app notice remains.
  }
}

/** Changes one finished turn, e.g. after the user created its project. */
export function updateTurn(
  key: string,
  index: number,
  change: Partial<Turn['reply']>,
) {
  updateConversation(key, (current) => ({
    turns: current.turns.map((turn, number) =>
      number === index
        ? { ...turn, reply: { ...turn.reply, ...change } }
        : turn,
    ),
  }));
  return conversation(key);
}
