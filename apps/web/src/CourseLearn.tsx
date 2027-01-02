import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
  BookOpen,
  FileText,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  Square,
  SquarePen,
  Waypoints,
} from 'lucide-react';
import { AssistantAccess } from './AssistantAccess';
import {
  chatRecord,
  conversationKey,
  openChat,
  newChat as startChat,
  runTurn,
  showConversation,
  stopTurn,
  updateConversation,
  useConversation,
} from './assistant-runs';
import { answerCard, chosenReach, submitMessage } from './chat-actions';
import {
  ChatTurn,
  EarlierQuestions,
  LiveTurn,
  MemoryReview,
  MessageField,
} from './ChatParts';
import { ask } from './ask';
import { SideChat } from './SideChat';
import { chatsChanged } from './chats-changed';
import { WorkspaceChats } from './ChatSidebar';
import { backToComposer, TooLong, tooLong } from './AddedMessages';
import { MemoryNotes } from './MemoryNotes';
import { ModelBar } from './ExternalSettings';
import { modelChoice } from './chat-models';
import { joinChanges, readNoteBox } from './memory';
import { usePrivateVault } from './PrivateVault';
import { readAgentSettings } from './assistant-store';
import { runAgent } from './assistant-api';
import { agentScopeSchema } from '../../../packages/domain/src/agent';
import { AgentDocuments, useAgentDocuments } from './AgentDocuments';
import { packCourseContext, documentContext } from './course-context';
import { type AssistantQuestion } from '../../../packages/domain/src/agent-plans';
import type { Project } from '../../../packages/domain/src/index';
import { useQuestions } from './assistant-questions';
import { Mails } from './Mails';
import { ChatReminders } from './Reminders';
import { type Confirm, type T, Modal } from './ui';
import './assistant.css';
import './course-learn.css';

type WorkspaceProps = {
  course: string;
  kind?: 'course' | 'project';
  t: T;
  confirm: Confirm;
  /** Shown beside the chat label, e.g. the course name. */
  title?: string;
  today: string;
  /** The project itself, so its chat knows deliverables and dates. */
  projects?: Project[];
  /** Extra top-bar buttons, e.g. switching to the Info view. */
  actions?: ReactNode;
  /** Cover the whole screen instead of sitting in the page. */
  fullscreen?: boolean;
};

export function CourseLearn({
  account,
  onSettings,
  ...props
}: WorkspaceProps & {
  account?: string;
  onSettings: () => void;
}) {
  return (
    <AssistantAccess
      account={account}
      onSettings={onSettings}
      t={props.t}
      header={props.actions}
    >
      {(id, encryptionKey, onLock) => (
        <LearningWorkspace
          {...props}
          account={id}
          encryptionKey={encryptionKey}
          onLock={onLock}
        />
      )}
    </AssistantAccess>
  );
}

const SIDEBAR_KEY = 'bot:learn-sidebar';
// Matches the CSS breakpoint where the Learn sidebar becomes a drawer.
const narrowScreen = () =>
  window.matchMedia?.('(max-width: 850px)').matches ?? false;

function LearningWorkspace({
  course,
  kind = 'course',
  account,
  encryptionKey,
  onLock,
  confirm,
  t,
  title,
  today,
  projects = [],
  actions,
  fullscreen = false,
}: WorkspaceProps & {
  account: string;
  encryptionKey: CryptoKey;
  onLock: () => void;
}) {
  const scope = agentScopeSchema.parse(`${kind}:${course}`);
  const chatLabel = t(kind === 'course' ? 'learnChat' : 'agentProjectChat');
  const sourcesLabel = t(kind === 'course' ? 'learnSources' : 'agentDocuments');
  const questionHint = t(
    kind === 'course' ? 'learnQuestionHint' : 'agentProjectQuestion',
  );
  const sources = useAgentDocuments(account, scope, encryptionKey, confirm, t);
  // Shared with the Assistant page: the same chats, recorded in the vault,
  // and an answer goes on when this view is closed.
  const vault = usePrivateVault().controller;
  const key = conversationKey(account, scope);
  const chat = useConversation(key);
  const { turns, draft, error } = chat;
  const questions = useQuestions(vault).filter(
    (stored) => stored.scope === scope,
  );
  const [problem, setProblem] = useState('');
  const placeName = (place: string) =>
    place === 'global' ? t('agentGlobalMemory') : (title ?? chatLabel);
  const [question, setQuestion] = useState('');
  const sending = chat.phase !== 'idle';
  const busy = sending || !!sources.busy;
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    if (typeof window === 'undefined') return true;
    // Narrow screens show the sidebar as a drawer that always starts closed.
    if (narrowScreen()) return false;
    return localStorage.getItem(SIDEBAR_KEY) !== 'closed';
  });
  function toggleSidebar(open: boolean) {
    setSidebarOpen(open);
    try {
      localStorage.setItem(SIDEBAR_KEY, open ? 'open' : 'closed');
    } catch {
      // Display preference only; ignore unavailable storage.
    }
  }
  function newChat() {
    startChat(key);
  }

  // An answer that arrives while this chat is on screen needs no notice.
  useEffect(() => {
    if (!fullscreen) return;
    showConversation(key);
    return () => showConversation(null);
  }, [key, fullscreen]);
  // A question that failed comes back to be sent again.
  useEffect(() => {
    if (!chat.failed) return;
    const { question } = chat.failed;
    updateConversation(key, { failed: null });
    if (question && question !== t('learnSummaryPrompt'))
      setQuestion(backToComposer(question));
  }, [chat.failed, key, t]);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, busy, draft, chat.steps, chat.added, chat.asked]);

  useEffect(() => {
    if (!question && input.current) input.current.style.height = '';
  }, [question]);

  /** What every question here is asked with, also in the side chat. */
  const asking = {
    ...{ account, encryptionKey, vault, scope, t, today, projects },
    scopeName: title ?? chatLabel,
    workspaces: [{ scope, name: title ?? chatLabel }],
    reach: chosenReach(sources),
  };

  function send(
    summarize = false,
    /** Sent instead of what is in the composer. */
    given?: string,
    known: AssistantQuestion[] = questions,
  ) {
    const prompt = summarize
      ? t('learnSummaryPrompt')
      : (given ?? question).trim();
    if (!prompt || (summarize && !sources.selected.length)) return;
    if (busy || !sources.ready) return;
    // On narrow screens the sidebar is a drawer over the chat; reveal the answer.
    if (narrowScreen()) setSidebarOpen(false);
    if (!summarize && given === undefined) setQuestion('');
    setProblem('');
    if (!summarize) {
      ask(key, {
        ...asking,
        question: prompt,
        questions: known,
      });
      return;
    }
    void runTurn(key, {
      question: prompt,
      recording: null,
      scopeName: title ?? chatLabel,
      record: async (current) => {
        if (!vault) return;
        await vault.api(
          '/api/assistant/chats',
          'PUT',
          chatRecord(scope, current),
        );
        chatsChanged();
      },
      work: async (signal, progress) => {
        progress.draft(prompt, '');
        const [notes, { sourceNames, excerpts }, settings, models] =
          await Promise.all([
            vault ? readNoteBox(vault, scope) : null,
            sources.approved(signal),
            readAgentSettings(account, encryptionKey),
            modelChoice({
              ...{ account, key: encryptionKey, vault },
              ...{ scopes: [scope], onWork: progress.models },
            }),
          ]);
        // A summary only needs the documents themselves.
        const batches = packCourseContext(excerpts, settings.contextLimit);
        // Summary parts are independent requests; run a few at once and keep
        // their answers in document order, also while they stream.
        const parts = batches.map(() => '');
        const { steps } = progress;
        const memory = notes?.look([...sourceNames.values()].join('\n'));
        const named = [
          ...new Set(batches.flat().map(({ source }) => source)),
        ].map((source) => sourceNames.get(source));
        if (named.length) steps.add('documents', named.join(', '));
        const results = await mapLimited(batches, 3, (batch) => {
          const part = batches.indexOf(batch);
          return runAgent(
            account,
            encryptionKey,
            batches.length > 1 ? t('learnSummaryPartPrompt') : prompt,
            {
              ...documentContext(batch),
              ...(memory && { memory: memory.context }),
            },
            signal,
            {
              onSending: () => progress.phase('waiting'),
              onText: (text) => {
                parts[part] = text;
                progress.draft(prompt, parts.filter(Boolean).join('\n\n'));
              },
              // Parts run at the same time; their notes would mix.
              ...(batches.length === 1 && { steps }),
              models,
            },
          ).then((result) => {
            if (batches.length > 1)
              steps.add('part', `${part + 1} / ${batches.length}`);
            return result;
          });
        });
        const answers = results.map(({ answer }) => answer);
        // Together, so that parts do not note the same thing twice.
        const noted = notes?.save(
          results.flatMap((result) => result.notes),
          new Set(),
        );
        noted?.saved.catch(() => {});
        const citations = [
          ...new Set(
            batches.flatMap((batch) => batch.map(({ source }) => source)),
          ),
        ].sort((a, b) => a - b);
        signal.throwIfAborted();
        return {
          question: prompt,
          answer: answers.join('\n\n'),
          remembered: joinChanges([], noted?.changes ?? []),
          // A summary in parts has no single document.
          ...(results.length === 1 &&
            results[0]!.document && { document: results[0]!.document }),
          sources: citations.map(
            (source) => `[${source}] ${sourceNames.get(source)}`,
          ),
        };
      },
    });
  }

  const submit = () =>
    submitMessage({
      ...{ key, chat, text: question, t, problem: setProblem },
      send: () => send(),
      added: () => setQuestion(''),
    });
  const reply = (id: string, answer: string | null) =>
    answerCard({
      ...{ key, chat, vault, questions, id, answer, t },
      send: (message, known) => send(false, message, known),
      problem: setProblem,
    });

  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const composer = (
    <form
      className="course-learn-composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <MessageField
        field={input}
        value={question}
        onChange={setQuestion}
        placeholder={questionHint}
        disabled={busy && !sending}
        t={t}
      />
      {sending && (
        <button
          type="button"
          className="course-learn-send"
          aria-label={t('learnStop')}
          title={t('learnStop')}
          onClick={() => {
            const asked = stopTurn(key);
            if (asked && asked !== t('learnSummaryPrompt'))
              setQuestion(backToComposer(asked));
          }}
        >
          <Square size={14} fill="currentColor" />
        </button>
      )}
      {(!sending || chat.canAdd) && (
        <button
          className="course-learn-send"
          type="submit"
          aria-label={t(sending ? 'addedSend' : 'assistantSend')}
          title={t(sending ? 'addedSend' : 'assistantSend')}
          disabled={
            !question.trim() ||
            tooLong(question) ||
            (!sending && (!sources.ready || busy))
          }
        >
          <ArrowUp size={18} />
        </button>
      )}
    </form>
  );

  return (
    <div
      className={`course-learn${fullscreen ? ' fullscreen' : ''}${
        sidebarOpen ? ' sidebar-open' : ''
      }${turns.length ? '' : ' empty'}`}
    >
      {sidebarOpen && (
        <button
          type="button"
          className="course-learn-scrim"
          aria-hidden="true"
          tabIndex={-1}
          onClick={() => toggleSidebar(false)}
        />
      )}
      <aside
        className="course-learn-sources"
        aria-label={sourcesLabel}
        hidden={!sidebarOpen}
      >
        <div className="course-learn-sidebar-top">
          <button
            type="button"
            className="course-learn-icon"
            onClick={() => toggleSidebar(false)}
            aria-label={t('learnHideSidebar')}
            title={t('learnHideSidebar')}
          >
            <PanelLeftClose size={18} />
          </button>
          <button
            type="button"
            className="course-learn-icon"
            onClick={onLock}
            aria-label={t('assistantLock')}
            title={t('assistantLock')}
          >
            <Lock size={16} />
          </button>
        </div>
        <button
          type="button"
          className="course-learn-nav"
          // A question being answered goes on when another chat is shown.
          disabled={!!sources.busy || !(turns.length || sending)}
          onClick={newChat}
        >
          <SquarePen size={16} />
          {t('learnNewChat')}
        </button>
        <button
          type="button"
          className="course-learn-nav"
          disabled={!sources.selected.length || busy}
          onClick={() => send(true)}
        >
          <BookOpen size={16} />
          {t('learnSummarize')}
        </button>
        <WorkspaceChats
          account={account}
          scope={scope}
          disabled={!!sources.busy}
          onOpen={() => {
            if (narrowScreen()) setSidebarOpen(false);
          }}
          t={t}
          confirm={confirm}
        />
        <h2 className="course-learn-section">
          <FileText size={14} />
          {sourcesLabel}
        </h2>
        <AgentDocuments sources={sources} disabled={sending} t={t} />
      </aside>
      <section className="course-learn-chat">
        <header className="course-learn-topbar">
          {!sidebarOpen && (
            <button
              type="button"
              className="course-learn-icon"
              onClick={() => toggleSidebar(true)}
              aria-label={t('learnShowSidebar')}
              title={t('learnShowSidebar')}
            >
              <PanelLeftOpen size={18} />
            </button>
          )}
          <h2>
            {chatLabel}
            {title && <span className="course-learn-subtitle">{title}</span>}
          </h2>
          {vault && (
            <button
              type="button"
              className="course-learn-icon"
              onClick={() => setKnowledgeOpen(true)}
              aria-label={t('knowledge')}
              title={t('knowledge')}
            >
              <Waypoints size={17} />
            </button>
          )}
          {actions}
          {(turns.length > 0 || sending) && (
            <button
              type="button"
              className="course-learn-icon"
              disabled={!!sources.busy}
              onClick={newChat}
              aria-label={t('learnNewChat')}
              title={t('learnNewChat')}
            >
              <SquarePen size={17} />
            </button>
          )}
        </header>
        <ModelBar
          {...{ account, encryptionKey, scope, chat, t }}
          busy={sending}
        />
        <div
          ref={log}
          className="course-learn-log"
          role="log"
          aria-label={chatLabel}
          aria-busy={!!draft?.text}
        >
          <div className="course-learn-thread">
            {!turns.length && (
              <div className="course-learn-welcome">
                <p className="course-learn-welcome-title">{chatLabel}</p>
                <p className="course-learn-empty">
                  {kind === 'course' ? t('learnChatHint') : questionHint}
                </p>
              </div>
            )}
            {turns.map((turn, index) => (
              <ChatTurn
                key={index}
                turn={turn}
                index={index}
                label={t('assistant')}
                sourcesLabel={sourcesLabel}
                questions={questions}
                answering={!busy || sending}
                again={turn.question !== t('learnSummaryPrompt')}
                againDisabled={busy}
                onSave={(file) => sources.upload([file], 'project')}
                onAnswer={reply}
                onAgain={(asked) => send(false, asked)}
                t={t}
              />
            ))}
            <LiveTurn
              chat={chat}
              label={t('assistant')}
              questions={questions}
              onAnswer={reply}
              t={t}
            />
            {sending && !draft?.text && (
              <p className="course-learn-typing" role="status">
                <span aria-hidden="true" />
                {t(
                  chat.phase === 'waiting'
                    ? 'assistantWaiting'
                    : chat.phase === 'searching'
                      ? 'assistantSearching'
                      : chat.phase === 'reading'
                        ? 'assistantReadingLinks'
                        : 'assistantSending',
                )}
              </p>
            )}
            {!busy && (
              <>
                <Mails
                  chatId={chat.chatId}
                  onContinue={(message) => send(false, message)}
                  t={t}
                />
                <ChatReminders chatId={chat.chatId} today={today} t={t} />
              </>
            )}
            <EarlierQuestions {...{ turns, questions, t }} onAnswer={reply} />
            <MemoryReview
              conversationKey={key}
              chat={chat}
              vault={vault}
              busy={busy}
              t={t}
            />
          </div>
        </div>
        <div className="course-learn-bottom">
          {(problem || error) && (
            <p className="alert error course-learn-error" role="alert">
              {problem || error}
            </p>
          )}
          <TooLong text={question} t={t} />
          {composer}
          <p className="course-learn-hint">{t('learnPrivacy')}</p>
        </div>
      </section>
      <SideChat
        log={log}
        chatKey={key}
        main={chat}
        asking={asking}
        questions={questions}
        ready={sources.ready && !sources.busy}
        onSave={(file) => sources.upload([file], 'project')}
        t={t}
      />
      {knowledgeOpen && (
        <Modal title={t('knowledge')} onClose={() => setKnowledgeOpen(false)}>
          <MemoryNotes
            scope={scope}
            placeName={placeName}
            onTidy={() => {
              setKnowledgeOpen(false);
              send(false, t('memoryTidyTask'));
            }}
            onChat={(chat) => {
              setKnowledgeOpen(false);
              openChat(key, chat);
            }}
            confirm={confirm}
            t={t}
          />
        </Modal>
      )}
    </div>
  );
}

/** Runs `work` over `items` with at most `limit` running at once, in order. */
async function mapLimited<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<R>,
) {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    // After a failure no further item starts; the error is reported once.
    while (!failed && next < items.length) {
      const index = next++;
      try {
        results[index] = await work(items[index]!);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  return results;
}
