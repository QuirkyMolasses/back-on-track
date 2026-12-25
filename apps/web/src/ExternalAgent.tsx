// The external agent's screen. Its state lives in external-store.ts, so work
// goes on when this page is closed.
import { AddedWaiting } from './AddedMessages';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Mails } from './Mails';
import { BriefView } from './AgentSteps';
import {
  ArrowUp,
  Bot,
  Loader2,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  Settings2,
  Square,
  SquarePen,
  Trash2,
} from 'lucide-react';
import {
  EXTERNAL,
  EXTERNAL_PREPROMPT,
  EXTERNAL_PROTOCOL,
  externalMarkdown,
  type ExternalStatus,
  type ExternalTurn,
} from '../../../packages/domain/src/external-agent';
import { AssistantDocumentCard } from './AssistantDocument';
import { askNotificationPermission } from './assistant-runs';
import { chatListOpenByDefault, rememberChatList } from './ChatSidebar';
import {
  externalStore,
  useExternalLive,
  useExternalState,
  type ExternalStore,
  type Live,
} from './external-store';
import { Markdown, StreamingMarkdown } from './Markdown';
import { usePrivateVault } from './PrivateVault';
import { Field, Modal, type Confirm, type T } from './ui';

type Props = {
  account: string;
  today: string;
  /** Switches back to the assistant. */
  onAssistant: () => void;
  confirm: Confirm;
  t: T;
};

const fill = (text: string, values: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, name: string) =>
    String(values[name] ?? all),
  );
/** Small amounts keep the digits that matter. */
const money = (value: number) =>
  `$${value.toFixed(value > 0 && value < 0.1 ? 4 : 2)}`;

export function ExternalAgent(props: Props) {
  const { controller } = usePrivateVault();
  if (!controller || controller.account !== props.account)
    return (
      <section className="panel">
        <p role="alert">{props.t('externalLocked')}</p>
        <button className="secondary" onClick={props.onAssistant}>
          <Bot size={15} /> {props.t('externalToAssistant')}
        </button>
      </section>
    );
  return <ExternalScreen store={externalStore(controller)} {...props} />;
}

/** Goes on with interrupted tasks on every page; renders nothing. */
export function ExternalAgentRunner({ today, t }: { today: string; t: T }) {
  const { controller } = usePrivateVault();
  useEffect(() => {
    if (controller) externalStore(controller).resume(today, t);
  }, [controller, today, t]);
  return null;
}

function ExternalScreen({
  store,
  today,
  onAssistant,
  confirm,
  t,
}: Props & { store: ExternalStore }) {
  const state = useExternalState(store);
  const { current, running } = state;
  const [chatsOpen, setChatsOpen] = useState(chatListOpenByDefault);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const working = running === current.id;
  const [full, setFull] = useState(false);

  useEffect(() => {
    store.watched = true;
    void store.load();
    void store.refreshStatus();
    // The credit stays right while the page is open and looked at.
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible')
        void store.refreshStatus(60_000);
    }, 120_000);
    return () => {
      store.watched = false;
      clearInterval(timer);
    };
  }, [store]);
  // Follows the newest text unless the user scrolled up to read.
  useEffect(() => {
    const element = log.current;
    if (!element) return;
    following.current = true;
    const observer = new ResizeObserver(() => {
      if (following.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element.firstElementChild!);
    return () => observer.disconnect();
  }, [current.id]);

  const showChats = (open: boolean) => {
    rememberChatList(open);
    setChatsOpen(open);
  };
  const send = (question: string) => {
    following.current = true;
    askNotificationPermission();
    void store.send(question, today, t);
  };
  const document_ = useMemo(
    () =>
      current.document.sections.length
        ? {
            title: current.document.title || current.title,
            markdown: externalMarkdown(current.document),
          }
        : null,
    [current.document, current.title],
  );
  const last = current.turns.at(-1);

  return (
    <div className={`assistant-layout${chatsOpen ? ' chats-open' : ''}`}>
      {chatsOpen && (
        <nav
          className="assistant-chats"
          aria-label={t('assistantHistoryTitle')}
        >
          <div className="assistant-chats-top">
            <h2>{t('assistantHistoryTitle')}</h2>
            <button
              type="button"
              className="course-learn-icon"
              onClick={() => store.newChat()}
              aria-label={t('learnNewChat')}
              title={t('learnNewChat')}
            >
              <SquarePen size={16} />
            </button>
            <button
              type="button"
              className="course-learn-icon"
              onClick={() => showChats(false)}
              aria-label={t('assistantChatsHide')}
              title={t('assistantChatsHide')}
            >
              <PanelLeftClose size={17} />
            </button>
          </div>
          {!state.loaded && !state.error && <p role="status">…</p>}
          {state.loaded && !state.chats.length && (
            <p className="subtle">{t('assistantHistoryEmpty')}</p>
          )}
          <ul>
            {state.chats.map((chat) => (
              <li
                key={chat.id}
                className={chat.id === current.id ? 'current' : undefined}
              >
                <button
                  type="button"
                  className="assistant-history-open"
                  onClick={() => store.openChat(chat.id)}
                >
                  <strong>{chat.title || t('assistantHistoryUntitled')}</strong>
                  <small>
                    {chat.id === running ? (
                      <>
                        <Loader2 size={12} className="spin" />{' '}
                        {t('assistantChatAnswering')}
                      </>
                    ) : (
                      new Date(chat.updated_at).toLocaleDateString()
                    )}
                  </small>
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('assistantHistoryDelete')}
                  title={t('assistantHistoryDelete')}
                  onClick={() =>
                    confirm(t('assistantHistoryDeleteConfirm'), () =>
                      store.deleteChat(chat.id),
                    )
                  }
                >
                  <Trash2 size={14} />
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <div className="assistant-chat">
        <header className="course-learn-topbar">
          {!chatsOpen && (
            <button
              type="button"
              className="course-learn-icon"
              onClick={() => showChats(true)}
              aria-label={t('assistantChatsShow')}
              title={t('assistantChatsShow')}
            >
              <PanelLeftOpen size={17} />
            </button>
          )}
          <h1 className="assistant-title">
            {t('externalAgent')}
            <span>{t('externalSubtitle')}</span>
          </h1>
          <button
            type="button"
            className="secondary agent-switch"
            onClick={onAssistant}
          >
            <Bot size={15} /> {t('externalToAssistant')}
          </button>
          {current.turns.length > 0 && (
            <button
              type="button"
              className="course-learn-icon"
              onClick={() => store.newChat()}
              aria-label={t('learnNewChat')}
              title={t('learnNewChat')}
            >
              <SquarePen size={17} />
            </button>
          )}
          <button
            type="button"
            className="course-learn-icon"
            disabled={!state.loaded}
            onClick={() => setSettingsOpen(true)}
            aria-label={t('externalSettings')}
            title={t('externalSettings')}
          >
            <Settings2 size={18} />
          </button>
        </header>
        <StatusBar
          store={store}
          status={state.status}
          cost={last?.cost ?? 0}
          t={t}
        />
        <div
          ref={log}
          className="course-learn-log"
          role="log"
          aria-label={t('externalAgent')}
          onScroll={(event) => {
            const element = event.currentTarget;
            following.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <
              80;
          }}
        >
          <div className="course-learn-thread">
            {current.turns.map((turn, index) => (
              <Turn
                key={turn.at}
                turn={turn}
                // The text being written now takes the place of the last one.
                working={working && index === current.turns.length - 1}
                t={t}
              />
            ))}
            {working && state.unread && <AddedWaiting t={t} />}
            {working && <LiveStep store={store} t={t} />}
            {document_ && <AssistantDocumentCard document={document_} t={t} />}
            {!working && (
              <Mails
                chatId={current.id}
                onContinue={(message) => void store.send(message, today, t)}
                t={t}
              />
            )}
            {current.brief && !working && (
              <BriefView brief={current.brief} t={t} />
            )}
            {current.notes.length > 0 && (
              <details className="external-details">
                <summary>
                  {fill(t('externalNotes'), { count: current.notes.length })}
                </summary>
                <ol>
                  {current.notes.map((note, index) => (
                    <li key={index}>{note}</li>
                  ))}
                </ol>
              </details>
            )}
            {current.sources.length > 0 && (
              <details className="external-details">
                <summary>
                  {fill(t('externalSources'), {
                    count: current.sources.length,
                  })}
                </summary>
                <ol>
                  {current.sources.map(({ title, url }) => (
                    <li key={url}>
                      {/^https?:\/\//i.test(url) ? (
                        <a href={url} target="_blank" rel="noopener noreferrer">
                          {title || url}
                        </a>
                      ) : (
                        title
                      )}
                    </li>
                  ))}
                </ol>
              </details>
            )}
            {last && !last.done && !running && (
              <div className="external-unfinished">
                <span>{t('externalUnfinished')}</span>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => void store.continue(today, t)}
                >
                  <Play size={14} /> {t('externalContinue')}
                </button>
              </div>
            )}
          </div>
        </div>
        <div className="course-learn-bottom">
          {state.error && (
            <p className="alert error course-learn-error" role="alert">
              {state.error}
            </p>
          )}
          {full && working && (
            <p className="alert error course-learn-error" role="alert">
              {t('addedFull')}
            </p>
          )}
          {running && !working && (
            <p className="course-learn-hint" role="status">
              {t('externalBusy')}
            </p>
          )}
          <Composer
            running={running !== null}
            canAdd={working}
            onSend={send}
            onAdd={(text) => {
              following.current = true;
              const outcome = store.add(text);
              setFull(outcome === 'full');
              return outcome === 'added';
            }}
            onStop={() => store.stop()}
            t={t}
          />
          <p className="course-learn-hint">{t('externalHint')}</p>
        </div>
      </div>
      {settingsOpen && (
        <Modal
          title={t('externalSettings')}
          onClose={() => setSettingsOpen(false)}
        >
          <Settings store={store} confirm={confirm} t={t} />
        </Modal>
      )}
    </div>
  );
}

function creditText(status: ExternalStatus | null, t: T) {
  const credit = status?.credit;
  if (!credit) return t('externalCreditUnknown');
  return credit.limit === null || credit.remaining === null
    ? fill(t('externalCreditSpent'), { spent: money(credit.spent) })
    : fill(t('externalCreditLeft'), {
        remaining: money(credit.remaining),
        limit: money(credit.limit),
      });
}

/** The remaining credit, the model at work and the cost; always visible. */
function StatusBar({
  store,
  status,
  cost,
  t,
}: {
  store: ExternalStore;
  status: ExternalStatus | null;
  cost: number;
  t: T;
}) {
  const live = useExternalLive(store);
  const credit = status?.credit;
  return (
    <div className="external-status">
      <span>
        {t('externalCredit')}: <strong>{creditText(status, t)}</strong>
      </span>
      {credit?.resetAt && (
        <span>
          {fill(t('externalCreditReset'), {
            date: new Date(credit.resetAt).toLocaleDateString(),
          })}
        </span>
      )}
      <span>
        {t('externalModelNow')}:{' '}
        <strong>{live?.model ?? t('externalModelLocal')}</strong>
      </span>
      {cost > 0 && (
        <span>
          {t('externalTaskCost')}: <strong>{money(cost)}</strong>
        </span>
      )}
      {credit?.remaining === 0 && <span>{t('externalCreditNone')}</span>}
    </div>
  );
}

const Turn = memo(function Turn({
  turn,
  working,
  t,
}: {
  turn: ExternalTurn;
  working: boolean;
  t: T;
}) {
  return (
    <div className="assistant-turn">
      <div className="course-learn-message user">
        <strong className="sr-only">{t('learnYou')}</strong>
        <p>{turn.question}</p>
      </div>
      <div className="course-learn-message assistant">
        <strong className="sr-only">{t('assistantReply')}</strong>
        {!working && turn.answer && (
          <div className="assistant-reply">
            <Markdown text={turn.answer} />
          </div>
        )}
        {turn.log.length > 0 && (
          <details className="external-details">
            <summary>
              {fill(t('externalSteps'), { count: turn.log.length })}
            </summary>
            <ol>
              {turn.log.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ol>
          </details>
        )}
      </div>
    </div>
  );
});

const phaseText = {
  thinking: 'externalWorking',
  writing: 'externalWriting',
  searching: 'externalSearching',
  reading: 'externalReading',
  waiting: 'externalWaiting',
} as const satisfies Record<NonNullable<Live>['phase'], string>;

/** The only part that is drawn again while text arrives. */
function LiveStep({ store, t }: { store: ExternalStore; t: T }) {
  const live = useExternalLive(store);
  if (!live) return null;
  return (
    <>
      {live.text && (
        <div className="course-learn-message assistant">
          <StreamingMarkdown text={live.text} />
        </div>
      )}
      <p className="course-learn-typing" role="status">
        <span aria-hidden="true" />
        {fill(t(phaseText[live.phase]), {
          step: live.step,
          detail: live.detail,
        })}
      </p>
    </>
  );
}

/** Keeps its own text, so typing never draws the conversation again. */
function Composer({
  running,
  canAdd,
  onSend,
  onAdd,
  onStop,
  t,
}: {
  running: boolean;
  /** The chat on screen is the one being worked on. */
  canAdd: boolean;
  onSend: (question: string) => void;
  /** Adds to the running task; false if it was not taken. */
  onAdd: (text: string) => boolean;
  onStop: () => void;
  t: T;
}) {
  const [text, setText] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  return (
    <form
      className="course-learn-composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim() || (running && !canAdd)) return;
        if (!running) onSend(text);
        else if (!onAdd(text)) return;
        setText('');
        if (input.current) input.current.style.height = 'auto';
      }}
    >
      <label className="course-learn-input">
        <span className="sr-only">{t('assistantMessage')}</span>
        <textarea
          ref={input}
          rows={1}
          placeholder={t('externalEmpty')}
          maxLength={EXTERNAL.question}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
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
      {running && (
        <button
          type="button"
          className="course-learn-send"
          onClick={onStop}
          aria-label={t('externalStop')}
          title={t('externalStop')}
        >
          <Square size={14} fill="currentColor" />
        </button>
      )}
      {(!running || canAdd) && (
        <button
          type="submit"
          className="course-learn-send"
          disabled={!text.trim()}
          aria-label={t(running ? 'addedSend' : 'assistantSend')}
          title={t(running ? 'addedSend' : 'assistantSend')}
        >
          <ArrowUp size={18} />
        </button>
      )}
    </form>
  );
}

function Settings({
  store,
  confirm,
  t,
}: {
  store: ExternalStore;
  confirm: Confirm;
  t: T;
}) {
  const { settings, memory, status } = useExternalState(store);
  const saved = settings.preprompt ?? EXTERNAL_PREPROMPT;
  const [preprompt, setPreprompt] = useState(saved);
  const [maxCost, setMaxCost] = useState(String(settings.maxCost));
  return (
    <div className="assistant-settings">
      <section>
        <Field label={t('externalPreprompt')}>
          <textarea
            className="external-preprompt"
            aria-label={t('externalPreprompt')}
            maxLength={EXTERNAL.preprompt}
            value={preprompt}
            onChange={(event) => setPreprompt(event.target.value)}
          />
        </Field>
        <p className="subtle">{t('externalPrepromptHint')}</p>
        <div className="assistant-actions">
          <button
            type="button"
            className="secondary"
            disabled={!preprompt.trim() || preprompt.trim() === saved}
            onClick={() =>
              store.saveSettings({
                preprompt:
                  preprompt.trim() === EXTERNAL_PREPROMPT
                    ? null
                    : preprompt.trim(),
              })
            }
          >
            {t('assistantSavePreprompt')}
          </button>
          {settings.preprompt !== null && (
            <button
              type="button"
              className="text-button"
              onClick={() => {
                store.saveSettings({ preprompt: null });
                setPreprompt(EXTERNAL_PREPROMPT);
              }}
            >
              {t('externalPrepromptReset')}
            </button>
          )}
        </div>
        <details className="external-details">
          <summary>{t('externalProtocol')}</summary>
          <pre className="assistant-request-json">{EXTERNAL_PROTOCOL}</pre>
        </details>
      </section>
      <section>
        <h3>{t('externalModels')}</h3>
        <p>
          {t('externalCredit')}: <strong>{creditText(status, t)}</strong>
        </p>
        <label>
          <input
            type="checkbox"
            checked={settings.paidModels}
            onChange={(event) =>
              store.saveSettings({ paidModels: event.target.checked })
            }
          />{' '}
          {t('externalPaid')}
        </label>
        <p className="subtle">{t('externalPaidHint')}</p>
        <Field label={t('externalMaxCost')}>
          <input
            type="number"
            min={0}
            max={1000}
            step={0.1}
            value={maxCost}
            onChange={(event) => setMaxCost(event.target.value)}
            onBlur={() => {
              const value = Number(maxCost);
              if (maxCost.trim() && value >= 0 && value <= 1_000)
                store.saveSettings({ maxCost: value });
              else setMaxCost(String(settings.maxCost));
            }}
          />
        </Field>
        {status?.models.length ? (
          <dl className="assistant-settings-list">
            {status.models.map(({ id, input, output }) => (
              <div key={id} style={{ display: 'contents' }}>
                <dt>{id}</dt>
                <dd>
                  {fill(t('externalModelPrice'), {
                    input: `$${input}`,
                    output: `$${output}`,
                  })}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="subtle">{t('externalModelsNone')}</p>
        )}
      </section>
      <section>
        <h3>{t('externalMemory')}</h3>
        <p className="subtle">{t('externalMemoryHint')}</p>
        {memory.length === 0 && <p>{t('externalMemoryEmpty')}</p>}
        <ul className="external-memory">
          {memory.map(({ id, text }) => (
            <li key={id}>
              <span>{text}</span>
              <button
                type="button"
                className="icon-button"
                aria-label={`${t('externalMemoryDelete')}: ${text.slice(0, 60)}`}
                title={t('externalMemoryDelete')}
                onClick={() => store.forget(id)}
              >
                <Trash2 size={14} />
              </button>
            </li>
          ))}
        </ul>
        {memory.length > 1 && (
          <button
            type="button"
            className="text-button"
            onClick={() =>
              confirm(t('externalMemoryClearConfirm'), () => store.forget(null))
            }
          >
            {t('externalMemoryClear')}
          </button>
        )}
      </section>
    </div>
  );
}
