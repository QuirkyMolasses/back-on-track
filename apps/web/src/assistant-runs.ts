// Assistant conversations that outlive the Assistant page. A question keeps
// running when the user switches to another page or scope; the finished
// turn is recorded in the encrypted chat history and, if the user is
// elsewhere, announced in the app and as a system notification.
import type { Brief } from '../../../packages/domain/src/agent-brief';
import {
  stepLog,
  storedSteps,
  type AgentStep,
  type StepLog,
} from '../../../packages/domain/src/agent-steps';
import { useSyncExternalStore } from 'react';
import type { NoteChange } from '../../../packages/domain/src/memory';
import type { AgentDocument } from '../../../packages/domain/src/agent-document';
import type { ProjectProposal } from '../../../packages/domain/src/agent-plans';
import {
  ASSISTANT_CHAT_ANSWER,
  ASSISTANT_CHAT_TURNS,
  chatTitle,
  mergeTurns,
  type AssistantChat,
} from '../../../packages/domain/src/assistant-chats';
import { QUESTION_LIMIT, withAdded } from '../../../packages/domain/src/agent';
import type { Additions } from './agent-loop';
import type { ModelWork } from './chat-models';
import type { Helper } from './subagents';
import type { Taken } from './measure';
import { errorText } from './ui';
import { answering, keepAwake } from './native-app';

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
    /** What the assistant did for this answer. */
    steps?: AgentStep[];
    /** The agent's own summary after this answer. */
    brief?: Brief;
    /** What it took; only known until the page is reloaded. */
    took?: Taken;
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
  /** What the user added while the question is being answered. */
  added: string[];
  /** How many of them the assistant has been given. */
  addedRead: number;
  /** Something can be added now. */
  canAdd: boolean;
  /** Works until the user presses Stop, which then keeps the result. */
  endless: boolean;
  /** Why the AI service cannot be used right now; the work waits for it. */
  waiting: string;
  /** Asked by the assistant while it goes on working. */
  asked: { id: string; text: string }[];
  /** What the assistant has done so far for the running question. */
  steps: AgentStep[];
  /** The model at work, and what the question cost; stays after the answer. */
  work: ModelWork | null;
  /** The subagents at work for the running question. */
  helpers: Helper[];
  phase: RunPhase;
  error: string;
  /** What the last answer changed in the memory, to undo it. */
  remembered: NoteChange[];
  /** Input of a failed run, handed back to the composer once. */
  failed: {
    question: string | null;
    recording: Blob | null;
    /** The question came from a recording (its transcript). */
    spoken: boolean;
  } | null;
};
export type Notice = {
  key: string;
  chatId: string;
  scopeName: string;
  ok: boolean;
};

/**
 * Conversations by chat. Each workspace (key) shows one of them; a chat that
 * is still being answered keeps running when another is shown, and is
 * recorded when its answer arrives.
 */
const chats = new Map<string, { key: string; conversation: Conversation }>();
const shown = new Map<string, string>();
/** Runs by chat id. */
const runs = new Map<string, AbortController>();
/** Chats whose question waits for its turn, is worked on or being saved. */
const held = new Set<string>();
/** Chats with something the vault does not have yet. */
const unsaved = new Set<string>();
/** Keeps a chat, also when another is shown before its work has begun. */
export async function hold(chatId: string, work: () => Promise<unknown>) {
  held.add(chatId);
  emit();
  try {
    await work();
  } finally {
    held.delete(chatId);
    emit();
  }
}
/** Whether a chat would be lost if it were let go now. */
const needed = (chatId: string) =>
  runs.has(chatId) ||
  held.has(chatId) ||
  (unsaved.has(chatId) && !!chat(chatId)?.turns.length);
/** The Android app stays awake while a question is being answered. */
const awake = () =>
  keepAwake(
    'answer',
    // Not while it only waits for the service to come back.
    [...runs.keys()].some((id) => !chat(id)?.waiting) ? answering : null,
  );
let notices: Notice[] = [];
let version = 0;
const listeners = new Set<() => void>();
const emit = () => {
  version++;
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const conversationKey = (account: string, scope: string) =>
  `${account}|${scope}`;
/** The chat beside the one a workspace shows; see SideChat.tsx. */
export const sideKey = (key: string) => `${key}|side`;
const workspaceOf = (key: string) => key.replace(/\|side$/, '');
/** What the experimental agent answers to a chat (experimental.ts). */
export const experimentKey = (key: string, chatId: string) =>
  `${key}|experiment|${chatId}`;
const isExperiment = (key: string) => key.includes('|experiment|');

const nothingAdded = {
  added: [],
  addedRead: 0,
  canAdd: false,
  asked: [],
  waiting: '',
  endless: false,
  helpers: [],
};
function fresh(): Conversation {
  return {
    chatId: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    turns: [],
    draft: null,
    ...nothingAdded,
    steps: [],
    work: null,
    phase: 'idle',
    error: '',
    remembered: [],
    failed: null,
  };
}
/** The conversation a workspace shows. */
export function conversation(key: string) {
  const id = shown.get(key);
  const entry = id === undefined ? undefined : chats.get(id);
  if (entry) return entry.conversation;
  const current = fresh();
  chats.set(current.chatId, { key, conversation: current });
  shown.set(key, current.chatId);
  return current;
}
function chat(chatId: string) {
  return chats.get(chatId)?.conversation;
}
function updateChat(
  chatId: string,
  change:
    Partial<Conversation> | ((current: Conversation) => Partial<Conversation>),
) {
  const entry = chats.get(chatId);
  if (!entry) return;
  entry.conversation = {
    ...entry.conversation,
    ...(typeof change === 'function' ? change(entry.conversation) : change),
  };
  emit();
}
export function updateConversation(
  key: string,
  change:
    Partial<Conversation> | ((current: Conversation) => Partial<Conversation>),
) {
  updateChat(conversation(key).chatId, change);
}
export function useConversation(key: string) {
  return useSyncExternalStore(subscribe, () => conversation(key));
}

/** Shows a chat in its workspace; the one shown before is let go if idle. */
function show(key: string, chatId: string) {
  const previous = shown.get(key);
  shown.set(key, chatId);
  if (previous && previous !== chatId && !needed(previous))
    chats.delete(previous);
  notices = notices.filter((notice) => notice.chatId !== chatId);
  emit();
}
/** Starts an empty chat; a question still being answered keeps running. */
export function newChat(key: string) {
  const current = fresh();
  chats.set(current.chatId, { key, conversation: current });
  show(key, current.chatId);
}
/** Shows a chat that is still in memory (e.g. still being answered). */
export function showChat(key: string, chatId: string) {
  const open = chats.get(chatId);
  if (!open || workspaceOf(open.key) !== key) return;
  open.key = key;
  show(key, chatId);
}
const recordedTurns = (record: AssistantChat): Turn[] =>
  record.turns.map((turn) => ({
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
      ...(turn.steps && { steps: turn.steps }),
      ...(turn.brief && { brief: turn.brief }),
    },
  }));
/** Shows a recorded chat; new questions continue it. */
export function openChat(key: string, record: AssistantChat) {
  // A chat being answered right now is shown as it is, not as recorded.
  const open = chats.get(record.id);
  if (open && workspaceOf(open.key) === key) {
    open.key = key;
    return show(key, record.id);
  }
  chats.set(record.id, {
    key,
    conversation: {
      ...fresh(),
      chatId: record.id,
      createdAt: record.created_at,
      turns: recordedTurns(record),
    },
  });
  show(key, record.id);
}

/**
 * Closes the chat beside the one of a workspace; `open` shows it there
 * instead. Without, a question still being answered goes on as in every chat
 * that is not on screen.
 */
export function leaveSide(key: string, open = false) {
  const side = sideKey(key);
  const id = shown.get(side);
  const entry = id === undefined ? undefined : chats.get(id);
  shown.delete(side);
  if (!id || !entry || entry.key !== side) return;
  if (open || needed(id)) entry.key = key;
  else chats.delete(id);
  if (open) show(key, id);
  else emit();
}

/** Adds turns another device recorded to a chat open here. */
export function adoptTurns(record: AssistantChat) {
  const open = chat(record.id);
  if (!open) return;
  const turns = mergeTurns(
    recordedTurns(record),
    open.turns,
    ASSISTANT_CHAT_TURNS,
  );
  if (turns !== open.turns) updateChat(record.id, { turns });
}

export type OpenChat = {
  scope: string;
  chatId: string;
  title: string;
  answering: boolean;
};
let running: { version: number; account: string; list: OpenChat[] } = {
  version: -1,
  account: '',
  list: [],
};
/**
 * Chats of an account the recorded ones do not show as they are: those being
 * answered, on screen or not, and those that failed or are not saved yet.
 */
export function openChats(account: string) {
  if (running.version !== version || running.account !== account)
    running = {
      version,
      account,
      list: [...chats].flatMap(([chatId, { key, conversation }]) => {
        const answering = runs.has(chatId) || held.has(chatId);
        if (
          !key.startsWith(`${account}|`) ||
          isExperiment(key) ||
          !(answering || unsaved.has(chatId))
        )
          return [];
        const { turns, draft, failed } = conversation;
        return [
          {
            scope: workspaceOf(key).slice(account.length + 1),
            // The name it is recorded with, so that it stays the same chat.
            title: chatTitle(
              turns[0]?.question ?? draft?.question ?? failed?.question ?? '',
            ),
            ...{ chatId, answering },
          },
        ];
      }),
    };
  return running.list;
}
export const useOpenChats = (account: string) =>
  useSyncExternalStore(subscribe, () => openChats(account));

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
    turns: current.turns.slice(-100).map((turn, index, kept) => ({
      question: turn.question,
      answer: turn.reply.text.slice(0, ASSISTANT_CHAT_ANSWER),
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
      ...(turn.reply.steps?.length && {
        steps: storedSteps(turn.reply.steps),
      }),
      // Only the last one counts; a few more show how it came about.
      ...(turn.reply.brief &&
        index >= kept.length - 5 && { brief: turn.reply.brief }),
    })),
  };
}

/** Why a run ended: the user stopped it, unlike a lock or a closed tab. */
export const STOPPED = new DOMException('Stopped', 'AbortError');

export type RunProgress = {
  phase: (phase: RunPhase) => void;
  draft: (question: string, text: string) => void;
  /** What is done for the answer, shown at once and kept with it. */
  steps: StepLog;
  additions: Additions & {
    open: () => void;
    /** Called with all of them whenever the user adds one. */
    watch: (listener: (added: string[]) => void) => void;
  };
  waiting: (reason: string | null) => void;
  models: (work: ModelWork) => void;
  helpers: (helpers: Helper[]) => void;
  /** Only the user ends this work; Stop then keeps what there is. */
  endless: () => void;
  ended: Promise<void>;
  /** Shows what the agent asked while it goes on working. */
  asked: (questions: { id: string; text: string }[]) => void;
};
export type RunResult = {
  question: string;
  answer: string;
  sources: string[];
  remembered?: NoteChange[];
  document?: AgentDocument;
  project?: ProjectProposal;
  questions?: { id: string; text: string }[];
  brief?: Brief;
  took?: Taken;
  /** It broke off; asked again, it goes on where it was. */
  unfinished?: true;
};
/** The brief a chat goes on with: the newest one there is. */
export const latestBrief = (turns: Turn[]) =>
  [...turns].reverse().find(({ reply }) => reply.brief)?.reply.brief;

const watching = new Map<string, (added: string[]) => void>();
/**
 * Adds a message to the question being answered. The assistant gets it with
 * its next step; an answer it is just writing is written once more.
 */
export function addToTurn(
  key: string,
  text: string,
): 'added' | 'closed' | 'full' {
  const { chatId, canAdd, draft, added } = conversation(key);
  const message = text.trim();
  if (!canAdd || !draft || !message) return 'closed';
  const next = [...added, message];
  if (withAdded(draft.question, next).length > QUESTION_LIMIT) return 'full';
  updateChat(chatId, { added: next });
  watching.get(chatId)?.(next);
  return 'added';
}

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
  // The run stays with this chat even if another one is shown meanwhile.
  chatId = conversation(key).chatId,
) {
  if (runs.has(chatId)) return;
  const controller = new AbortController();
  runs.set(chatId, controller);
  unsaved.add(chatId);
  awake();
  let question = options.question;
  let latest: { question: string; text: string } | null = null;
  let flush: ReturnType<typeof setTimeout> | undefined;
  updateChat(chatId, {
    phase: options.recording ? 'transcribing' : 'sending',
    error: '',
    failed: null,
    draft: question === null ? null : { question, text: '' },
    ...nothingAdded,
    steps: [],
    work: null,
  });
  const steps = stepLog((list) => {
    if (!controller.signal.aborted && runs.get(chatId) === controller)
      updateChat(chatId, { steps: list });
  });
  const active = () => !controller.signal.aborted;
  let end = () => {};
  const progress: RunProgress = {
    steps,
    endless: () => {
      if (active()) updateChat(chatId, { endless: true });
    },
    ended: new Promise((resolve) => (end = resolve)),
    asked: (asked) => {
      if (active()) updateChat(chatId, { asked });
    },
    models: (work) => {
      if (active()) updateChat(chatId, { work });
    },
    helpers: (helpers) => {
      if (active()) updateChat(chatId, { helpers });
    },
    waiting: (reason) => {
      if (!active()) return;
      updateChat(chatId, { waiting: reason ?? '' });
      awake();
    },
    additions: {
      watch: (listener) => watching.set(chatId, listener),
      open: () => {
        if (active()) updateChat(chatId, { canAdd: true });
      },
      take: () => {
        const added = (active() && chat(chatId)?.added) || [];
        if (added.length) updateChat(chatId, { addedRead: added.length });
        return added;
      },
      close: () => {
        const current = chat(chatId);
        if (!active() || !current) return true;
        if (current.added.length > current.addedRead) return false;
        updateChat(chatId, { canAdd: false });
        return true;
      },
    },
    phase: (phase) => {
      if (!controller.signal.aborted) updateChat(chatId, { phase });
    },
    draft: (asked, text) => {
      question = asked;
      latest = { question: asked, text };
      // Streamed text reaches the screen at most every 70 ms: one render per
      // word made typing and scrolling lag during long answers.
      if (!flush)
        flush = setTimeout(() => {
          flush = undefined;
          if (!controller.signal.aborted && runs.get(chatId) === controller)
            updateChat(chatId, { draft: latest });
        }, 70);
    },
  };
  endings.set(chatId, end);
  try {
    const result = await options.work(controller.signal, progress);
    controller.signal.throwIfAborted();
    updateChat(chatId, (current) => ({
      turns: [
        ...current.turns,
        {
          // Kept as one text: every reader of the chat sees all of it.
          question: withAdded(result.question, current.added),
          at: new Date().toISOString(),
          reply: {
            text: result.answer,
            audio: null,
            sources: result.sources,
            ...(result.document && { document: result.document }),
            ...(result.project && { project: result.project }),
            ...(result.questions?.length && { questions: result.questions }),
            ...(steps.list().length && { steps: steps.list() }),
            ...(result.brief && { brief: result.brief }),
            ...(result.took && { took: result.took }),
          },
        },
      ],
      remembered: result.remembered ?? [],
      // The answer is complete: the next question may be asked while the
      // chat is still being saved.
      draft: null,
      ...nothingAdded,
      steps: [],
      phase: 'idle',
    }));
    // The run is over; a next question in this chat may start right away
    // (its own save follows this one in the vault's queue).
    if (runs.get(chatId) === controller) runs.delete(chatId);
    awake();
    emit();
    // Whoever saw the answer may leave while it is still being saved.
    let seen = isSeen(key, chatId);
    try {
      const current = chat(chatId);
      if (current) await options.record(current);
      // Unless the next question is already being answered.
      if (!runs.has(chatId)) unsaved.delete(chatId);
    } catch (failure) {
      seen = false;
      updateChat(chatId, {
        error: `The answer could not be saved to your encrypted chat history: ${errorText(failure)}`,
      });
    }
    if (!seen) announce(key, chatId, options.scopeName, true);
  } catch (failure) {
    if (controller.signal.aborted) return;
    updateChat(chatId, {
      error: errorText(failure),
      failed: {
        // What was added comes back with it.
        question:
          question === null
            ? null
            : withAdded(question, chat(chatId)?.added ?? []),
        recording: question === null ? options.recording : null,
        spoken: options.recording !== null,
      },
    });
    announce(key, chatId, options.scopeName, false);
  } finally {
    clearTimeout(flush);
    if (endings.get(chatId) === end) {
      endings.delete(chatId);
      watching.delete(chatId);
    }
    // Only a run that is still registered (one that failed) is closed here;
    // a later question in the same chat is not touched.
    if (runs.get(chatId) === controller) {
      runs.delete(chatId);
      awake();
      if (!controller.signal.aborted)
        updateChat(chatId, {
          draft: null,
          ...nothingAdded,
          steps: [],
          phase: 'idle',
        });
    }
  }
}

/** Ends work without an end of its own, by chat. */
const endings = new Map<string, () => void>();

/**
 * Stops the answer of the chat on screen; returns what was asked. Work that
 * only the user ends is finished with what there is: nothing comes back.
 */
export function stopTurn(key: string) {
  const { chatId, draft, added, endless } = conversation(key);
  const end = endings.get(chatId);
  if (endless && end) {
    updateChat(chatId, { endless: false });
    end();
    return null;
  }
  runs.get(chatId)?.abort(STOPPED);
  runs.delete(chatId);
  held.delete(chatId);
  unsaved.delete(chatId);
  awake();
  updateChat(chatId, {
    draft: null,
    ...nothingAdded,
    steps: [],
    phase: 'idle',
  });
  return draft && withAdded(draft.question, added);
}

/** Stops every run of an account and forgets its conversations (on lock). */
export function closeConversations(account: string) {
  for (const [chatId, entry] of chats)
    if (entry.key.startsWith(`${account}|`)) {
      runs.get(chatId)?.abort();
      runs.delete(chatId);
      held.delete(chatId);
      unsaved.delete(chatId);
      chats.delete(chatId);
    }
  awake();
  for (const key of shown.keys())
    if (key.startsWith(`${account}|`)) shown.delete(key);
  notices = notices.filter(({ key }) => !key.startsWith(`${account}|`));
  emit();
}

// The conversation on screen (Assistant page open, tab visible) needs no
// announcement; answers in other workspaces, chats or pages do.
let showing: string | null = null;
export function showConversation(key: string | null) {
  showing = key;
  const onScreen = key === null ? undefined : shown.get(key);
  if (onScreen && notices.some((notice) => notice.chatId === onScreen)) {
    notices = notices.filter((notice) => notice.chatId !== onScreen);
    emit();
  }
}
const isOnScreen = (place: string, chatId: string) =>
  showing === workspaceOf(place) && shown.get(place) === chatId;
const isVisible = () =>
  typeof document === 'undefined' || document.visibilityState === 'visible';
const isSeen = (from: string, chatId: string) =>
  isVisible() && isOnScreen(chats.get(chatId)?.key ?? from, chatId);
function announce(
  from: string,
  chatId: string,
  scopeName: string,
  ok: boolean,
) {
  // A side chat may have been closed or become the main one meanwhile.
  const place = chats.get(chatId)?.key ?? from;
  if (isExperiment(place)) return;
  const key = workspaceOf(place);
  const onScreen = isOnScreen(place, chatId);
  if (onScreen && isVisible()) return;
  if (!onScreen)
    notices = [
      ...notices.filter((notice) => notice.chatId !== chatId),
      { key, chatId, scopeName, ok },
    ];
  emit();
  void systemNotification(ok);
}
let wanted: string | null = null;
/** The workspace of the notice just opened, for the page that opens. */
export const wantedScope = () => wanted;
export const clearWantedScope = () => {
  wanted = null;
};
/** Opens the chat a notice is about, when it is still in memory. */
export function openNotice(notice: Notice) {
  wanted = notice.key.slice(notice.key.indexOf('|') + 1);
  showChat(notice.key, notice.chatId);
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
export async function systemNotification(ok: boolean) {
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
