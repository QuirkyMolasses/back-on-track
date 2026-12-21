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
} from 'lucide-react';
import { ASSISTANT_TEXT_LIMIT } from '../../../packages/domain/src/assistant';
import { type CourseChatMessage } from '../../../packages/domain/src/course-learning';
import { AssistantAccess } from './AssistantAccess';
import { readAgentSettings } from './assistant-store';
import { runAgent } from './assistant-api';
import {
  AgentMemoryPanel,
  AgentProposals,
  useAgentMemory,
} from './AgentMemoryPanel';
import {
  agentScopeSchema,
  projectProposals,
  type AgentMemoryProposal,
} from '../../../packages/domain/src/agent';
import { AgentDocuments, useAgentDocuments } from './AgentDocuments';
import {
  contextForQuestion,
  packCourseContext,
  approvedAgentContext,
} from './course-context';
import { errorText, type Confirm, type T } from './ui';
import './course-learn.css';

type WorkspaceProps = {
  course: string;
  kind?: 'course' | 'project';
  t: T;
  confirm: Confirm;
  /** Shown beside the chat label, e.g. the course name. */
  title?: string;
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

type Message = CourseChatMessage & { sources?: string[] };

function LearningWorkspace({
  course,
  kind = 'course',
  account,
  encryptionKey,
  onLock,
  confirm,
  t,
  title,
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
  const [proposals, setProposals] = useState<AgentMemoryProposal[]>([]);
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);
  const [sending, setSending] = useState(false);
  // True once the encrypted request has left the browser.
  const [waiting, setWaiting] = useState(false);
  // The prompt being answered and the reply so far, while it streams.
  const [draft, setDraft] = useState<{ prompt: string; text: string } | null>(
    null,
  );
  const busy = sending || !!sources.busy;
  const [error, setError] = useState('');
  const lifetime = useRef<AbortSignal>(null);
  const operation = useRef<AbortController>(null);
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
    setMessages([]);
    setProposals([]);
    setError('');
  }

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, busy, draft]);

  useEffect(() => {
    if (!question && input.current) input.current.style.height = '';
  }, [question]);

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    const lifetimeSignal = lifetime.current;
    if (
      !lifetimeSignal ||
      lifetimeSignal.aborted ||
      operation.current ||
      !sources.ready ||
      sources.busy
    )
      return;
    const controller = new AbortController();
    operation.current = controller;
    const signal = AbortSignal.any([lifetimeSignal, controller.signal]);
    setSending(true);
    setWaiting(false);
    setError('');
    try {
      await action(signal);
    } catch (failure) {
      if (!signal.aborted) setError(errorText(failure));
    } finally {
      operation.current = null;
      if (!lifetimeSignal.aborted) {
        setDraft(null);
        setSending(false);
      }
    }
  }

  function send(summarize = false) {
    const prompt = summarize ? t('learnSummaryPrompt') : question.trim();
    if (!prompt || (summarize && !sources.selected.length)) return;
    if (!memory.ready || memory.saving) return;
    // On narrow screens the sidebar is a drawer over the chat; reveal the answer.
    if (narrowScreen()) setSidebarOpen(false);
    void run(async (signal) => {
      const [approved, { sourceNames, excerpts }, settings] = await Promise.all(
        [
          memory.approved(),
          sources.approved(signal),
          readAgentSettings(account, encryptionKey),
        ],
      );
      const batches = summarize
        ? packCourseContext(excerpts, settings.contextLimit)
        : [
            contextForQuestion(
              excerpts,
              prompt,
              sourceNames,
              settings.contextLimit,
            ),
          ];
      // Summary parts are independent requests; run a few at once and keep
      // their answers in document order, also while they stream.
      const parts = batches.map(() => '');
      setDraft({ prompt, text: '' });
      const results = await mapLimited(batches, 3, (batch) => {
        const part = batches.indexOf(batch);
        return runAgent(
          account,
          encryptionKey,
          batches.length > 1 ? t('learnSummaryPartPrompt') : prompt,
          approvedAgentContext(batch, approved),
          signal,
          () => setWaiting(true),
          (text) => {
            parts[part] = text;
            if (!signal.aborted)
              setDraft({ prompt, text: parts.filter(Boolean).join('\n\n') });
          },
        );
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
      const answer = answers.join('\n\n');
      signal.throwIfAborted();
      setProposals(projectProposals(suggestions, approved.project));
      setMessages((current) => [
        ...current,
        { role: 'user', content: prompt },
        {
          role: 'assistant',
          content: answer,
          sources: citations.map(
            (source) => `[${source}] ${sourceNames.get(source)}`,
          ),
        },
      ]);
      if (!summarize) setQuestion('');
    });
  }

  const composer = (
    <form
      className="course-learn-composer"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <label className="course-learn-input">
        <span className="sr-only">{t('assistantMessage')}</span>
        <textarea
          ref={input}
          rows={1}
          placeholder={questionHint}
          maxLength={ASSISTANT_TEXT_LIMIT}
          disabled={busy}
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
      {sending ? (
        <button
          type="button"
          className="course-learn-send"
          aria-label={t('learnStop')}
          title={t('learnStop')}
          onClick={() => operation.current?.abort()}
        >
          <Square size={14} fill="currentColor" />
        </button>
      ) : (
        <button
          className="course-learn-send"
          type="submit"
          aria-label={t('assistantSend')}
          title={t('assistantSend')}
          disabled={
            !sources.ready ||
            busy ||
            !memory.ready ||
            memory.saving ||
            !question.trim()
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
      }${messages.length ? '' : ' empty'}`}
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
          disabled={busy || !messages.length}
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
          {actions}
          {messages.length > 0 && (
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
            {!messages.length && (
              <div className="course-learn-welcome">
                <p className="course-learn-welcome-title">{chatLabel}</p>
                <p className="course-learn-empty">
                  {kind === 'course' ? t('learnChatHint') : questionHint}
                </p>
              </div>
            )}
            {messages.map((message, index) => (
              <div
                className={`course-learn-message ${message.role}`}
                key={index}
              >
                <strong className="sr-only">
                  {t(message.role === 'user' ? 'learnYou' : 'assistant')}
                </strong>
                <p>{message.content}</p>
                {!!message.sources?.length && (
                  <details>
                    <summary>{sourcesLabel}</summary>
                    <ul>
                      {message.sources.map((source) => (
                        <li key={source}>{source}</li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            ))}
            {draft && (
              <>
                <div className="course-learn-message user">
                  <strong className="sr-only">{t('learnYou')}</strong>
                  <p>{draft.prompt}</p>
                </div>
                {draft.text && (
                  <div className="course-learn-message assistant">
                    <strong className="sr-only">{t('assistant')}</strong>
                    <p>{draft.text}</p>
                  </div>
                )}
              </>
            )}
            {sending && !draft?.text && (
              <p className="course-learn-typing" role="status">
                <span aria-hidden="true" />
                {t(waiting ? 'assistantWaiting' : 'assistantSending')}
              </p>
            )}
            <AgentProposals
              proposals={proposals}
              t={t}
              disabled={busy || memory.saving}
              onSave={(index) => {
                void memory.save(proposals[index]!).then((saved) => {
                  if (saved)
                    setProposals((current) =>
                      current.filter((_, position) => position !== index),
                    );
                });
              }}
              onDismiss={(index) =>
                setProposals((current) =>
                  current.filter((_, position) => position !== index),
                )
              }
            />
          </div>
        </div>
        <div className="course-learn-bottom">
          {error && (
            <p className="alert error course-learn-error" role="alert">
              {error}
            </p>
          )}
          {composer}
          <p className="course-learn-hint">{t('learnPrivacy')}</p>
        </div>
      </section>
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
