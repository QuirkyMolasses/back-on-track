import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
  BookOpen,
  FileText,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Square,
  SquarePen,
  Waypoints,
} from 'lucide-react';
import { QUESTION_LIMIT } from '../../../packages/domain/src/agent';
import { AssistantAccess } from './AssistantAccess';
import { AssistantDocumentCard } from './AssistantDocument';
import {
  chatRecord,
  conversationKey,
  latestBrief,
  newChat as startChat,
  addToTurn,
  runTurn,
  showConversation,
  stopTurn,
  updateConversation,
  useConversation,
} from './assistant-runs';
import { isWebNote, SourceLabel } from './AssistantReplyParts';
import { chatsChanged, WorkspaceChats } from './ChatSidebar';
import {
  AddedMessages,
  backToComposer,
  TooLong,
  tooLong,
} from './AddedMessages';
import { KnowledgeNotes } from './KnowledgeNotes';
import { AgentSteps } from './AgentSteps';
import { Markdown, StreamingMarkdown } from './Markdown';
import { usePrivateVault } from './PrivateVault';
import { readAgentSettings } from './assistant-store';
import { runAgent } from './assistant-api';
import {
  AgentMemoryPanel,
  AgentProposals,
  MovedMemories,
  useAgentMemory,
} from './AgentMemoryPanel';
import {
  agentScopeSchema,
  memoryAccess,
  projectProposals,
  type AgentMemoryProposal,
} from '../../../packages/domain/src/agent';
import { AgentDocuments, useAgentDocuments } from './AgentDocuments';
import {
  startingExcerpts,
  packCourseContext,
  approvedAgentContext,
} from './course-context';
import {
  projectsForAgent,
  type AssistantQuestion,
} from '../../../packages/domain/src/agent-plans';
import type { Project } from '../../../packages/domain/src/index';
import { QuestionCard } from './AssistantPlans';
import { answerQuestion, useQuestions } from './assistant-questions';
import { Mails } from './Mails';
import { openableDocuments } from './agent-desk';
import { aboutQuestion, answerInChat, gatherForQuestion } from './chat-answer';
import { errorText, type Confirm, type T, Modal } from './ui';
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
  const memory = useAgentMemory(account, scope, encryptionKey);
  // Shared with the Assistant page: the same chats, recorded in the vault,
  // and an answer goes on when this view is closed.
  const vault = usePrivateVault().controller;
  const key = conversationKey(account, scope);
  const chat = useConversation(key);
  const { turns, draft, proposals, error } = chat;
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
    if (busy || !sources.ready || !memory.ready || memory.saving) return;
    // On narrow screens the sidebar is a drawer over the chat; reveal the answer.
    if (narrowScreen()) setSidebarOpen(false);
    if (!summarize && given === undefined) setQuestion('');
    setProblem('');
    // Words typed in this chat; only these may reach a search engine.
    const typedBefore = turns.flatMap(({ question }) =>
      question && question !== t('learnSummaryPrompt') ? [question] : [],
    );
    const { chatId } = chat;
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
        const [
          approved,
          { sourceNames, sourceIds, excerpts },
          settings,
          gathered,
        ] = await Promise.all([
          memory.approved(),
          sources.approved(signal),
          readAgentSettings(account, encryptionKey),
          summarize
            ? null
            : gatherForQuestion({
                ...{ vault, scope, typedBefore, signal, progress, t },
                question: prompt,
              }),
        ]);
        if (gathered) {
          const selected = startingExcerpts(
            excerpts,
            prompt,
            sourceNames,
            settings.contextLimit,
          );
          return answerInChat({
            ...{ account, encryptionKey, vault, scope, chatId, typedBefore },
            place: title ?? chatLabel,
            earlier: turns.map(({ question, reply }) => ({
              question: question ?? '',
              answer: reply.text,
            })),
            ...{ sourceNames, gathered, signal, progress, t },
            question: prompt,
            context: {
              ...approvedAgentContext(selected, approved),
              memoryPlaces: memoryAccess(scope, t('agentGlobalMemory'), [
                { scope, name: title ?? chatLabel },
              ]),
              today,
              ...(projects.length && {
                projects: projectsForAgent(projects, today),
              }),
            },
            questions: known,
            projects: scope.startsWith('project:')
              ? [
                  {
                    id: scope.slice('project:'.length),
                    name: title ?? chatLabel,
                  },
                ]
              : [],
            documents: selected.map(({ source }) => source),
            things: openableDocuments(
              excerpts,
              selected,
              sourceNames,
              sourceIds,
            ),
            memories: memory.reachable(aboutQuestion(prompt, typedBefore)),
            brief: latestBrief(turns),
          });
        }
        // A summary only needs the documents themselves.
        const batches = packCourseContext(excerpts, settings.contextLimit);
        // Summary parts are independent requests; run a few at once and keep
        // their answers in document order, also while they stream.
        const parts = batches.map(() => '');
        const { steps } = progress;
        const remembered = approved.global.length + approved.project.length;
        if (remembered) steps.add('memory', String(remembered));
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
            approvedAgentContext(batch, approved),
            signal,
            () => progress.phase('waiting'),
            (text) => {
              parts[part] = text;
              progress.draft(prompt, parts.filter(Boolean).join('\n\n'));
            },
            // Parts run at the same time; their notes would mix.
            batches.length === 1 ? steps : undefined,
          ).then((result) => {
            if (batches.length > 1)
              steps.add('part', `${part + 1} / ${batches.length}`);
            return result;
          });
        });
        const answers = results.map(({ answer }) => answer);
        const suggestions: AgentMemoryProposal[] = results.flatMap(
          ({ proposals }) => proposals,
        );
        const citations = [
          ...new Set(
            batches.flatMap((batch) => batch.map(({ source }) => source)),
          ),
        ].sort((a, b) => a - b);
        signal.throwIfAborted();
        return {
          question: prompt,
          answer: answers.join('\n\n'),
          proposals: projectProposals(suggestions, approved.project),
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

  /** Sends a question, or adds to the one being answered. */
  function submit() {
    if (tooLong(question)) return;
    if (!sending) return send();
    if (!chat.canAdd || !question.trim()) return;
    const outcome = addToTurn(key, question);
    if (outcome === 'added') setQuestion('');
    setProblem(outcome === 'full' ? t('addedFull') : '');
  }

  /** Saves the answer to a question of the assistant and goes on with it. */
  function reply(stored: AssistantQuestion, answer: string) {
    if (!vault) return;
    const { answered, saved } = answerQuestion(vault, stored, answer);
    saved.catch((failure: unknown) => setProblem(errorText(failure)));
    const message = t('assistantAnswerSent')
      .replace('{question}', () => stored.question)
      .replace('{answer}', () => answer)
      .slice(0, QUESTION_LIMIT);
    // Added to an answer that is coming, or known with the next message.
    if (sending) {
      addToTurn(key, message);
      return;
    }
    send(
      false,
      message,
      questions.map((other) => (other.id === stored.id ? answered : other)),
    );
  }

  const dropProposal = (index: number) =>
    updateConversation(key, (current) => ({
      proposals: current.proposals.filter((_, position) => position !== index),
    }));

  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  const composer = (
    <form
      className="course-learn-composer"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <label className="course-learn-input">
        <span className="sr-only">{t('assistantMessage')}</span>
        <textarea
          ref={input}
          rows={1}
          placeholder={questionHint}
          disabled={busy && !sending}
          value={question}
          onChange={(event) => {
            setQuestion(event.target.value);
            const field = event.currentTarget;
            field.style.height = 'auto';
            field.style.height = `${Math.min(field.scrollHeight, 220)}px`;
          }}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
      </label>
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
            (!sending &&
              (!sources.ready || busy || !memory.ready || memory.saving))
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
          disabled={busy || !turns.length}
          onClick={newChat}
        >
          <SquarePen size={16} />
          {t('learnNewChat')}
        </button>
        <button
          type="button"
          className="course-learn-nav"
          disabled={
            !sources.selected.length || busy || !memory.ready || memory.saving
          }
          onClick={() => send(true)}
        >
          <BookOpen size={16} />
          {t('learnSummarize')}
        </button>
        <WorkspaceChats
          account={account}
          scope={scope}
          disabled={busy}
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
        <AgentMemoryPanel memory={memory} confirm={confirm} busy={busy} t={t} />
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
          {turns.length > 0 && (
            <button
              type="button"
              className="course-learn-icon"
              disabled={busy}
              onClick={newChat}
              aria-label={t('learnNewChat')}
              title={t('learnNewChat')}
            >
              <SquarePen size={17} />
            </button>
          )}
        </header>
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
              <Fragment key={index}>
                <div className="course-learn-message user">
                  <strong className="sr-only">{t('learnYou')}</strong>
                  <p>{turn.question}</p>
                </div>
                <div className="course-learn-message assistant">
                  <strong className="sr-only">{t('assistant')}</strong>
                  <div className="assistant-reply">
                    <Markdown text={turn.reply.text} />
                  </div>
                  {turn.reply.document && (
                    <AssistantDocumentCard
                      document={turn.reply.document}
                      onSave={(file) => sources.upload([file], 'project')}
                      t={t}
                    />
                  )}
                  {turn.reply.questions?.map((asked) => {
                    const stored = questions.find(({ id }) => id === asked.id);
                    return (
                      <QuestionCard
                        key={asked.id}
                        text={asked.text}
                        stored={stored}
                        disabled={busy && !sending}
                        onAnswer={(answer) => stored && reply(stored, answer)}
                        t={t}
                      />
                    );
                  })}
                  {turn.reply.sources.filter(isWebNote).map((note) => (
                    <p key={note} className="assistant-web-note">
                      {note}
                    </p>
                  ))}
                  {turn.reply.sources.some((source) => !isWebNote(source)) && (
                    <details>
                      <summary>{sourcesLabel}</summary>
                      <ul>
                        {turn.reply.sources
                          .filter((source) => !isWebNote(source))
                          .map((source) => (
                            <li key={source}>
                              <SourceLabel source={source} />
                            </li>
                          ))}
                      </ul>
                    </details>
                  )}
                  <AgentSteps
                    steps={turn.reply.steps}
                    brief={turn.reply.brief}
                    t={t}
                  />
                  {turn.question &&
                    turn.question !== t('learnSummaryPrompt') && (
                      <button
                        type="button"
                        className="text-button assistant-speak"
                        disabled={busy || !memory.ready || memory.saving}
                        title={t('askAgainHint')}
                        onClick={() => send(false, turn.question!)}
                      >
                        <RotateCcw size={15} />
                        {t('askAgain')}
                      </button>
                    )}
                </div>
              </Fragment>
            ))}
            {draft && (
              <>
                <div className="course-learn-message user">
                  <strong className="sr-only">{t('learnYou')}</strong>
                  <p>{draft.question}</p>
                </div>
                <AddedMessages added={chat.added} read={chat.addedRead} t={t} />
                <AgentSteps live steps={chat.steps} t={t} />
                {chat.asked.map(({ id, text }) => {
                  const stored = questions.find((asked) => asked.id === id);
                  return (
                    <QuestionCard
                      key={id}
                      text={text}
                      stored={stored}
                      disabled={false}
                      onAnswer={(answer) => stored && reply(stored, answer)}
                      t={t}
                    />
                  );
                })}
                {draft.text && (
                  <div className="course-learn-message assistant">
                    <strong className="sr-only">{t('assistant')}</strong>
                    <div className="assistant-reply">
                      <StreamingMarkdown text={draft.text} />
                    </div>
                  </div>
                )}
              </>
            )}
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
              <Mails
                chatId={chat.chatId}
                onContinue={(message) => send(false, message)}
                t={t}
              />
            )}
            <MovedMemories
              moves={chat.moves}
              placeName={placeName}
              t={t}
              disabled={busy || memory.saving}
              onUndo={(move) =>
                void memory.undo(move).then((undone) => {
                  if (undone)
                    updateConversation(key, (current) => ({
                      moves: current.moves.filter(({ id }) => id !== move.id),
                    }));
                })
              }
            />
            <AgentProposals
              proposals={proposals}
              placeName={placeName}
              t={t}
              disabled={busy || memory.saving}
              onSave={(index) => {
                void memory.save(proposals[index]!).then((saved) => {
                  if (saved) dropProposal(index);
                });
              }}
              onDismiss={(index) => dropProposal(index)}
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
      {knowledgeOpen && (
        <Modal title={t('knowledge')} onClose={() => setKnowledgeOpen(false)}>
          <KnowledgeNotes confirm={confirm} t={t} />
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
