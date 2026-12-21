import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
  Globe,
  History,
  Info,
  Lock,
  Mic,
  Send,
  Settings2,
  Square,
  SquarePen,
  Trash2,
  Volume2,
} from 'lucide-react';
import { z } from 'zod';
import {
  assistantChatSchema,
  type AssistantChat,
} from '../../../packages/domain/src/assistant-chats';
import {
  askNotificationPermission,
  chatRecord,
  closeConversations,
  conversationKey,
  newChat,
  openChat,
  runTurn,
  showConversation,
  updateConversation,
  useConversation,
} from './assistant-runs';
import { usePrivateVault } from './PrivateVault';
import {
  ASSISTANT_PREPROMPT_LIMIT,
  ASSISTANT_TEXT_LIMIT,
} from '../../../packages/domain/src/assistant';
import {
  assistantModels,
  type AssistantModels,
  runAgent,
  synthesizeAssistantReply,
  transcribeAssistantRecording,
} from './assistant-api';
import { recordMicrophone, recordingAsWav } from './assistant-audio';
import {
  preferWebSearch,
  searchWithExtension,
  WebSearchProblem,
  webSearchPreferred,
} from './web-search';
import type { WebSource } from '../../../packages/domain/src/web-search';
import {
  readAgentSettings,
  hasAssistantPreprompt,
  readPrepromptForSend,
  saveAssistantPreprompt,
} from './assistant-store';
import { errorText, Field, Modal, type Confirm, type T } from './ui';
import { AgentRequestSettings, LastAgentRequest } from './AgentRequestSettings';
import { AssistantAccess } from './AssistantAccess';
import {
  AgentMemoryPanel,
  AgentProposals,
  useAgentMemory,
} from './AgentMemoryPanel';
import {
  agentScopeSchema,
  type AgentScope,
} from '../../../packages/domain/src/agent';
import type { Workspace } from '../../../packages/domain/src/index';
import { AgentDocuments, useAgentDocuments } from './AgentDocuments';
import { approvedAgentContext, contextForQuestion } from './course-context';
import './course-learn.css';
import './assistant.css';

export function AssistantPage({
  account,
  onSettings,
  t,
  confirm,
  workspace,
}: {
  account?: string;
  onSettings: () => void;
  t: T;
  confirm: Confirm;
  workspace: Pick<Workspace, 'projects' | 'courses'>;
}) {
  const [selected, setSelected] = useState('personal');
  // Kept here so the dialog stays open when switching scope remounts the turn.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const projects = (workspace.projects ?? []).map(({ id, name }) => ({
    scope: `project:${id}`,
    name,
  }));
  const courses = workspace.courses.map(({ id, name }) => ({
    scope: `course:${id}`,
    name,
  }));
  const active = [...projects, ...courses].find(
    ({ scope }) => scope === selected,
  );
  const scope = agentScopeSchema.parse(active?.scope ?? 'personal');
  const scopeOptions = (
    <>
      <option value="personal">{t('agentPersonal')}</option>
      {projects.length > 0 && (
        <optgroup label={t('projects')}>
          {projects.map(({ scope, name }) => (
            <option key={scope} value={scope}>
              {name}
            </option>
          ))}
        </optgroup>
      )}
      {courses.length > 0 && (
        <optgroup label={t('courses')}>
          {courses.map(({ scope, name }) => (
            <option key={scope} value={scope}>
              {name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );
  return (
    <div className="assistant-page">
      <AssistantAccess account={account} onSettings={onSettings} t={t}>
        {(id, encryptionKey, onLock) => (
          <AssistantTurn
            key={scope}
            scope={scope}
            scopeName={active?.name ?? t('agentPersonal')}
            scopeOptions={scopeOptions}
            onScope={setSelected}
            settingsOpen={settingsOpen}
            onSettingsOpen={setSettingsOpen}
            account={id}
            encryptionKey={encryptionKey}
            t={t}
            onLock={onLock}
            confirm={confirm}
          />
        )}
      </AssistantAccess>
    </div>
  );
}

const phaseStatus = {
  opening: 'assistantOpeningMic',
  recording: 'assistantRecording',
  saving: 'assistantSavingPreprompt',
  transcribing: 'assistantTranscribing',
  searching: 'assistantSearching',
  sending: 'assistantSending',
  waiting: 'assistantWaiting',
  speaking: 'assistantSpeaking',
} as const;

function AssistantTurn({
  scope,
  scopeName,
  scopeOptions,
  onScope,
  settingsOpen,
  onSettingsOpen,
  account,
  encryptionKey,
  onLock,
  t,
  confirm,
}: {
  scope: AgentScope;
  scopeName: string;
  scopeOptions: ReactNode;
  onScope: (scope: string) => void;
  settingsOpen: boolean;
  onSettingsOpen: (open: boolean) => void;
  account: string;
  encryptionKey: CryptoKey;
  onLock: () => void;
  t: T;
  confirm: Confirm;
}) {
  const memory = useAgentMemory(account, scope, encryptionKey);
  const sources = useAgentDocuments(account, scope, encryptionKey, confirm, t);
  const key = conversationKey(account, scope);
  const chat = useConversation(key);
  const { turns, draft, proposals } = chat;
  const vault = usePrivateVault().controller;
  const [webSearch, setWebSearch] = useState(webSearchPreferred);
  const [infoOpen, setInfoOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  // Answers finishing in this conversation need no notice while it is shown.
  useEffect(() => {
    showConversation(key);
    return () => showConversation(null);
  }, [key]);
  const [text, setText] = useState('');
  const [preprompt, setPreprompt] = useState('');
  const [savedPreprompt, setSavedPreprompt] = useState(false);
  const [recording, setRecording] = useState<Blob | string | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // Recording, saving and speaking belong to this page; answering a
  // question runs on in the background (see assistant-runs).
  const [localPhase, setPhase] = useState<
    'idle' | 'opening' | 'recording' | 'saving' | 'speaking'
  >('idle');
  const phase: 'idle' | keyof typeof phaseStatus =
    localPhase !== 'idle' ? localPhase : chat.phase;
  const ready =
    memory.ready && !memory.saving && sources.ready && !sources.busy;
  const [localError, setError] = useState('');
  const error = localError || chat.error;
  // A failed question comes back to the composer so it can be resent.
  useEffect(() => {
    if (!chat.failed) return;
    const { question, recording: clip, spoken } = chat.failed;
    updateConversation(key, { failed: null });
    if (clip) setRecording(clip);
    // A transcript goes back to its own editor, typed text to the composer.
    else if (question && spoken) setRecording(question);
    else if (question) setText(question);
  }, [chat.failed, key]);
  const stop = useRef<(() => void) | null>(null);
  const lifetime = useRef<AbortSignal>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    void hasAssistantPreprompt(account)
      .then((saved) => {
        if (!controller.signal.aborted) setSavedPreprompt(saved);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setError(errorText(error));
      });
    return () => controller.abort();
  }, [account]);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, phase, proposals, draft]);
  useEffect(() => {
    if (!text && input.current) input.current.style.height = '';
  }, [text]);

  const canRecord = Boolean(
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof MediaRecorder !== 'undefined' &&
    typeof OfflineAudioContext !== 'undefined',
  );

  async function record() {
    const signal = lifetime.current;
    if (!signal || phase !== 'idle' || !ready) return;
    setError('');
    setPhase('opening');
    try {
      const clip = await recordMicrophone(signal, (finish) => {
        stop.current = finish;
        setPhase('recording');
      });
      if (!signal.aborted) {
        if (clip.size) setRecording(clip);
        else setError(t('assistantEmptyRecording'));
      }
    } catch {
      if (!signal.aborted) setError(t('assistantMicError'));
    } finally {
      stop.current = null;
      if (!signal.aborted) setPhase('idle');
    }
  }

  async function persistPreprompt(value: string, signal: AbortSignal) {
    await saveAssistantPreprompt(account, encryptionKey, value);
    signal.throwIfAborted();
    setSavedPreprompt(Boolean(value.trim()));
    setPreprompt('');
  }

  async function changePreprompt(value: string) {
    const signal = lifetime.current;
    if (!signal || phase !== 'idle') return;
    setError('');
    setPhase('saving');
    try {
      await persistPreprompt(value, signal);
    } catch (error) {
      if (!signal.aborted) setError(errorText(error));
    } finally {
      if (!signal.aborted) setPhase('idle');
    }
  }

  /**
   * Web pages for a question, found by the paired browser extension. A search
   * that cannot run does not stop the answer: it comes back as a note.
   */
  async function webResults(
    question: string,
    signal: AbortSignal,
  ): Promise<{ results: WebSource[]; note: string }> {
    const integration = z
      .object({
        connections: z
          .array(
            z.object({
              extension_id: z.string().nullish(),
              revoked: z.boolean().nullish(),
            }),
          )
          .catch([]),
      })
      .safeParse(vault ? await vault.api('/api/integration', 'GET') : null);
    const ids = integration.success
      ? integration.data.connections.flatMap((row) =>
          row.extension_id && !row.revoked ? [row.extension_id] : [],
        )
      : [];
    try {
      return {
        results: await searchWithExtension(ids, question, signal),
        note: '',
      };
    } catch (error) {
      if (!(error instanceof WebSearchProblem)) throw error;
      const note =
        t(
          error.reason === 'extension'
            ? 'assistantWebNoExtension'
            : error.reason === 'permission'
              ? 'assistantWebNoPermission'
              : 'assistantWebFailed',
        ) + (error.detail ? ` (${error.detail})` : '');
      return { results: [], note: note.slice(0, 1_000) };
    }
  }

  function send(voice?: Blob | string) {
    if (phase !== 'idle' || !ready) return;
    const typed = typeof voice === 'string' ? voice : text;
    if (!(voice instanceof Blob) && !typed.trim()) return;
    askNotificationPermission();
    const typedPreprompt = preprompt;
    // The composer empties right away; a failed run hands the input back.
    if (voice !== undefined) setRecording(null);
    else setText('');
    setError('');
    const recordTo = vault;
    const searchWeb = webSearch;
    void runTurn(key, {
      question: voice instanceof Blob ? null : typed,
      recording: voice instanceof Blob ? voice : null,
      scopeName,
      // Accounts keep chats in their encrypted vault; signed-out local use
      // (no vault) keeps them only on screen.
      record: async (current) => {
        if (!recordTo) return;
        await recordTo.api(
          '/api/assistant/chats',
          'PUT',
          chatRecord(scope, current),
        );
      },
      work: async (signal, progress) => {
        let question = typed;
        if (voice instanceof Blob) {
          const wav = await recordingAsWav(voice);
          signal.throwIfAborted();
          question = await transcribeAssistantRecording(
            account,
            encryptionKey,
            wav,
            signal,
          );
          signal.throwIfAborted();
          progress.phase('sending');
        }
        progress.draft(question, '');
        if (searchWeb) progress.phase('searching');
        // Saving the instructions, gathering memory and documents and the
        // web search are independent, so they run at the same time.
        const [, approved, { sourceNames, excerpts }, settings, found] =
          await Promise.all([
            typedPreprompt.trim()
              ? saveAssistantPreprompt(account, encryptionKey, typedPreprompt)
              : undefined,
            memory.approved(),
            sources.approved(signal),
            readAgentSettings(account, encryptionKey),
            searchWeb
              ? webResults(question, signal)
              : { results: [], note: '' },
          ]);
        const web = found.results;
        if (searchWeb) progress.phase('sending');
        if (typedPreprompt.trim()) {
          setSavedPreprompt(true);
          setPreprompt('');
        }
        const selected = contextForQuestion(
          excerpts,
          question,
          sourceNames,
          settings.contextLimit,
        );
        const result = await runAgent(
          account,
          encryptionKey,
          question,
          {
            ...approvedAgentContext(selected, approved),
            ...(web.length && { web }),
          },
          signal,
          () => progress.phase('waiting'),
          (answer) => progress.draft(question, answer),
        );
        return {
          question,
          answer: result.answer,
          proposals: result.proposals,
          sources: [
            ...[...new Set(selected.map(({ source }) => source))]
              .sort((a, b) => a - b)
              .map((source) => `[${source}] ${sourceNames.get(source)}`),
            ...web
              .map(({ title, url }) => `${title.slice(0, 200)} — ${url}`)
              .filter((source) => source.length <= 1_000),
            // Answered without the web: say why, next to the sources.
            ...(found.note ? [found.note] : []),
          ],
        };
      },
    });
  }

  async function speak(index: number) {
    const signal = lifetime.current;
    const reply = turns[index]?.reply;
    if (!signal || phase !== 'idle' || !reply) return;
    setPhase('speaking');
    setError('');
    try {
      const audio = await synthesizeAssistantReply(
        account,
        encryptionKey,
        reply.text,
        signal,
      );
      if (!signal.aborted)
        updateConversation(key, (current) => ({
          turns: current.turns.map((turn, position) =>
            position === index
              ? { ...turn, reply: { ...turn.reply, audio } }
              : turn,
          ),
        }));
    } catch (error) {
      if (!signal.aborted) setError(errorText(error));
    } finally {
      if (!signal.aborted) setPhase('idle');
    }
  }

  const busy = phase !== 'idle';
  return (
    <>
      <div className={`assistant-chat${turns.length ? '' : ' empty'}`}>
        <header className="course-learn-topbar">
          <h1 className="assistant-title">
            {t('assistant')}
            <span>{scopeName}</span>
          </h1>
          {turns.length > 0 && (
            <button
              type="button"
              className="course-learn-icon"
              disabled={busy}
              onClick={() => {
                newChat(key);
                setError('');
              }}
              aria-label={t('learnNewChat')}
              title={t('learnNewChat')}
            >
              <SquarePen size={17} />
            </button>
          )}
          <button
            type="button"
            className="course-learn-icon"
            onClick={() => setInfoOpen(true)}
            aria-label={t('assistantInfoOpen')}
            title={t('assistantInfoOpen')}
          >
            <Info size={17} />
          </button>
          <button
            type="button"
            className="course-learn-icon"
            onClick={() => setHistoryOpen(true)}
            aria-label={t('assistantHistoryOpen')}
            title={t('assistantHistoryOpen')}
          >
            <History size={17} />
          </button>
          <button
            type="button"
            className="course-learn-icon"
            onClick={() => onSettingsOpen(true)}
            aria-label={t('assistantSettings')}
            title={t('assistantSettings')}
          >
            <Settings2 size={18} />
          </button>
          <button
            type="button"
            className="course-learn-icon"
            onClick={() => {
              // Locking stops running questions and clears open chats.
              closeConversations(account);
              onLock();
            }}
            aria-label={t('assistantLock')}
            title={t('assistantLock')}
          >
            <Lock size={16} />
          </button>
        </header>
        <div
          ref={log}
          className="course-learn-log"
          role="log"
          aria-label={t('assistant')}
          aria-live="polite"
          aria-busy={!!draft?.text}
        >
          <div className="course-learn-thread">
            {!turns.length && (
              <div className="course-learn-welcome">
                <p className="course-learn-welcome-title">{scopeName}</p>
                <p className="course-learn-empty">{t('assistantEmpty')}</p>
              </div>
            )}
            {turns.map((turn, index) => (
              <div className="assistant-turn" key={index}>
                <div className="course-learn-message user">
                  <strong className="sr-only">{t('learnYou')}</strong>
                  <p>{turn.question}</p>
                </div>
                <div className="course-learn-message assistant">
                  <strong className="sr-only">{t('assistantReply')}</strong>
                  <p className="assistant-reply">{turn.reply.text}</p>
                  {turn.reply.sources.filter(isWebNote).map((note) => (
                    <p key={note} className="assistant-web-note">
                      {note}
                    </p>
                  ))}
                  {turn.reply.sources.some((source) => !isWebNote(source)) && (
                    <details>
                      <summary>{t('learnSources')}</summary>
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
                  {turn.reply.audio ? (
                    <SpokenReply audio={turn.reply.audio} t={t} />
                  ) : (
                    <button
                      type="button"
                      className="text-button assistant-speak"
                      disabled={busy}
                      onClick={() => void speak(index)}
                    >
                      <Volume2 size={15} />
                      {t('assistantReadAloud')}
                    </button>
                  )}
                </div>
              </div>
            ))}
            {draft && (
              <div className="assistant-turn">
                <div className="course-learn-message user">
                  <strong className="sr-only">{t('learnYou')}</strong>
                  <p>{draft.question}</p>
                </div>
                {draft.text && (
                  <div className="course-learn-message assistant">
                    <strong className="sr-only">{t('assistantReply')}</strong>
                    <p className="assistant-reply">{draft.text}</p>
                  </div>
                )}
              </div>
            )}
            {busy && !draft?.text && (
              <p className="course-learn-typing" role="status">
                <span aria-hidden="true" />
                {t(phaseStatus[phase])}
              </p>
            )}
            <AgentProposals
              proposals={proposals}
              t={t}
              disabled={busy || memory.saving}
              onSave={(index) => {
                void memory.save(proposals[index]!).then((saved) => {
                  if (saved)
                    updateConversation(key, (current) => ({
                      proposals: current.proposals.filter(
                        (_, position) => position !== index,
                      ),
                    }));
                });
              }}
              onDismiss={(index) =>
                updateConversation(key, (current) => ({
                  proposals: current.proposals.filter(
                    (_, position) => position !== index,
                  ),
                }))
              }
            />
          </div>
        </div>
        <div className="course-learn-bottom">
          {recording !== null && (
            <div className="assistant-recording">
              {typeof recording === 'string' ? (
                <Field label={t('assistantTranscript')}>
                  <textarea
                    rows={3}
                    value={recording}
                    onChange={(event) => setRecording(event.target.value)}
                    disabled={busy}
                  />
                </Field>
              ) : (
                <p>{t('assistantRecordingReady')}</p>
              )}
              <div className="assistant-actions">
                <button
                  className="secondary"
                  disabled={
                    busy ||
                    !ready ||
                    (typeof recording === 'string' && !recording.trim())
                  }
                  onClick={() => void send(recording)}
                >
                  <Send size={16} />
                  {t(
                    typeof recording === 'string'
                      ? 'assistantSendTranscript'
                      : 'assistantSendRecording',
                  )}
                </button>
                <button
                  className="text-button"
                  disabled={busy}
                  onClick={() => setRecording(null)}
                >
                  {t('assistantDiscard')}
                </button>
              </div>
            </div>
          )}
          {error && (
            <p className="alert error course-learn-error" role="alert">
              {error}
            </p>
          )}
          <form
            className="course-learn-composer"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <label className="course-learn-input">
              <span className="sr-only">{t('assistantMessage')}</span>
              <textarea
                ref={input}
                rows={1}
                placeholder={t('assistantEmpty')}
                maxLength={ASSISTANT_TEXT_LIMIT}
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
                disabled={busy}
              />
            </label>
            <button
              type="button"
              className={`course-learn-icon assistant-web${webSearch ? ' on' : ''}`}
              disabled={busy}
              aria-pressed={webSearch}
              onClick={() => {
                preferWebSearch(!webSearch);
                setWebSearch(!webSearch);
              }}
              aria-label={t('assistantWebToggle')}
              title={t(webSearch ? 'assistantWebOn' : 'assistantWebOff')}
            >
              <Globe size={17} />
            </button>
            {phase === 'recording' ? (
              <button
                type="button"
                className="course-learn-icon"
                onClick={() => stop.current?.()}
                aria-label={t('assistantStop')}
                title={t('assistantStop')}
              >
                <Square size={15} fill="currentColor" />
              </button>
            ) : (
              canRecord &&
              recording === null && (
                <button
                  type="button"
                  className="course-learn-icon"
                  disabled={busy || !ready}
                  onClick={() => void record()}
                  aria-label={t('assistantRecord')}
                  title={t('assistantRecord')}
                >
                  <Mic size={18} />
                </button>
              )
            )}
            <button
              type="submit"
              className="course-learn-send"
              disabled={busy || !text.trim() || !ready}
              aria-label={t('assistantSend')}
              title={t('assistantSend')}
            >
              <ArrowUp size={18} />
            </button>
          </form>
          <p className="course-learn-hint">
            {canRecord ? t('assistantPrivacy') : t('assistantMicUnavailable')}
          </p>
        </div>
      </div>
      {infoOpen && (
        <Modal
          title={t('assistantInfoTitle')}
          onClose={() => setInfoOpen(false)}
        >
          <AssistantInfo t={t} />
        </Modal>
      )}
      {historyOpen && (
        <Modal
          title={t('assistantHistoryTitle')}
          onClose={() => setHistoryOpen(false)}
        >
          <ChatHistory
            scope={scope}
            openId={chat.chatId}
            busy={busy}
            t={t}
            confirm={confirm}
            onOpen={(stored) => {
              openChat(key, stored);
              setError('');
              setHistoryOpen(false);
            }}
            onDeleted={(id) => {
              if (id === chat.chatId) newChat(key);
            }}
          />
        </Modal>
      )}
      {settingsOpen && (
        <Modal
          title={t('assistantSettings')}
          onClose={() => onSettingsOpen(false)}
        >
          <AssistantSettings
            account={account}
            encryptionKey={encryptionKey}
            scope={scope}
            scopeOptions={scopeOptions}
            onScope={onScope}
            preprompt={preprompt}
            onPreprompt={setPreprompt}
            savedPreprompt={savedPreprompt}
            onSavePreprompt={(value) => void changePreprompt(value)}
            sources={sources}
            memory={memory}
            busy={busy}
            confirm={confirm}
            t={t}
          />
        </Modal>
      )}
    </>
  );
}

function AssistantSettings({
  account,
  encryptionKey,
  scope,
  scopeOptions,
  onScope,
  preprompt,
  onPreprompt,
  savedPreprompt,
  onSavePreprompt,
  sources,
  memory,
  busy,
  confirm,
  t,
}: {
  account: string;
  encryptionKey: CryptoKey;
  scope: AgentScope;
  scopeOptions: ReactNode;
  onScope: (scope: string) => void;
  preprompt: string;
  onPreprompt: (value: string) => void;
  savedPreprompt: boolean;
  onSavePreprompt: (value: string) => void;
  sources: ReturnType<typeof useAgentDocuments>;
  memory: ReturnType<typeof useAgentMemory>;
  busy: boolean;
  confirm: Confirm;
  t: T;
}) {
  const [current, setCurrent] = useState<string | null>(null);
  const [models, setModels] = useState<AssistantModels | null>(null);
  useEffect(() => {
    let active = true;
    void readPrepromptForSend(account, encryptionKey)
      .then((value) => {
        if (active) setCurrent(value);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [account, encryptionKey, savedPreprompt]);
  useEffect(() => {
    const controller = new AbortController();
    void assistantModels(account, controller.signal)
      .then(setModels)
      .catch(() => {});
    return () => controller.abort();
  }, [account]);
  return (
    <div className="assistant-settings">
      <p className="subtle">{t('assistantSettingsHint')}</p>
      <section>
        <h3>{t('assistantScopeSection')}</h3>
        <Field label={t('agentActiveProject')}>
          <select
            value={scope}
            disabled={busy}
            onChange={(event) => onScope(event.target.value)}
          >
            {scopeOptions}
          </select>
        </Field>
      </section>
      <section>
        <h3>{t('assistantInstructionsSection')}</h3>
        <p className="assistant-settings-label">
          {t('assistantCurrentPreprompt')}
        </p>
        <p className="assistant-settings-value">
          {current?.trim() ? current : t('assistantNoPreprompt')}
        </p>
        <form
          className="assistant-preprompt"
          onSubmit={(event) => {
            event.preventDefault();
            if (preprompt.trim()) onSavePreprompt(preprompt);
          }}
        >
          <Field label={t('assistantPreprompt')}>
            <textarea
              aria-describedby="assistant-preprompt-hint"
              rows={3}
              maxLength={ASSISTANT_PREPROMPT_LIMIT}
              value={preprompt}
              onChange={(event) => onPreprompt(event.target.value)}
              disabled={busy}
            />
          </Field>
          <p id="assistant-preprompt-hint" className="subtle">
            {t(
              savedPreprompt
                ? 'assistantPrepromptSaved'
                : 'assistantPrepromptHint',
            )}
          </p>
          <div className="assistant-actions">
            <button
              type="submit"
              className="secondary"
              disabled={busy || !preprompt.trim()}
            >
              {t('assistantSavePreprompt')}
            </button>
            {savedPreprompt && (
              <button
                type="button"
                className="text-button"
                disabled={busy}
                onClick={() => onSavePreprompt('')}
              >
                {t('assistantRemovePreprompt')}
              </button>
            )}
          </div>
        </form>
      </section>
      <section>
        <h3>{t('assistantRequestSection')}</h3>
        <AgentRequestSettings
          account={account}
          encryptionKey={encryptionKey}
          models={models}
          busy={busy}
          t={t}
        />
      </section>
      <section>
        <h3>{t('assistantFixedSection')}</h3>
        <dl className="assistant-settings-list">
          <dt>{t('assistantProviderHost')}</dt>
          <dd>{models?.host || t('assistantModelUnknown')}</dd>
          <dt>{t('assistantChatModel')}</dt>
          <dd>{models?.chat ?? t('assistantModelUnknown')}</dd>
          <dt>{t('assistantTranscriptionModel')}</dt>
          <dd>
            {models
              ? (models.transcription ?? t('assistantProviderDefault'))
              : t('assistantModelUnknown')}
          </dd>
          <dt>{t('assistantSpeechModel')}</dt>
          <dd>
            {models
              ? `${models.speech ?? t('assistantProviderDefault')}${
                  models.voice ? ` · ${models.voice}` : ''
                }`
              : t('assistantModelUnknown')}
          </dd>
          <dt>{t('assistantProviderStorage')}</dt>
          <dd>{t('assistantProviderStorageOff')}</dd>
          <dt>{t('assistantTimeout')}</dt>
          <dd>{t('assistantTimeoutValue')}</dd>
          <dt>{t('assistantHistory')}</dt>
          <dd>{t('assistantHistoryValue')}</dd>
        </dl>
      </section>
      <section>
        <h3>{t('assistantLastRequest')}</h3>
        <LastAgentRequest
          account={account}
          encryptionKey={encryptionKey}
          models={models}
          t={t}
        />
      </section>
      <section>
        <h3>{t('assistantKnowledgeSection')}</h3>
        <p className="subtle">{t('assistantMemoryMode')}</p>
        <AgentDocuments sources={sources} disabled={busy} t={t} />
        <AgentMemoryPanel memory={memory} confirm={confirm} busy={busy} t={t} />
      </section>
    </div>
  );
}

function SpokenReply({ audio, t }: { audio: Blob; t: T }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const source = URL.createObjectURL(audio);
    setUrl(source);
    return () => URL.revokeObjectURL(source);
  }, [audio]);
  return (
    <div className="assistant-playback">
      <small>{t('assistantVoiceDisclosure')}</small>
      {url && (
        <audio controls src={url} aria-label={t('assistantVoiceDisclosure')} />
      )}
    </div>
  );
}

/** Recorded chats of this scope, newest first, from the encrypted vault. */
function ChatHistory({
  scope,
  openId,
  busy,
  t,
  confirm,
  onOpen,
  onDeleted,
}: {
  scope: AgentScope;
  openId: string;
  busy: boolean;
  t: T;
  confirm: Confirm;
  onOpen: (chat: AssistantChat) => void;
  onDeleted: (id: string) => void;
}) {
  const vault = usePrivateVault().controller;
  const [chats, setChats] = useState<AssistantChat[] | null>(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!vault) {
      setError(t('assistantHistoryLocked'));
      return;
    }
    let alive = true;
    vault
      .api('/api/assistant/chats', 'GET')
      .then((raw) => {
        if (alive)
          setChats(
            z
              .object({ chats: z.array(assistantChatSchema) })
              .parse(raw)
              .chats.filter((chat) => chat.scope === scope),
          );
      })
      .catch((failure: unknown) => {
        if (alive) setError(errorText(failure));
      });
    return () => {
      alive = false;
    };
  }, [vault, scope, version, t]);
  const remove = (chat: AssistantChat) =>
    confirm(t('assistantHistoryDeleteConfirm'), () => {
      void vault
        ?.api('/api/assistant/chats', 'DELETE', { id: chat.id })
        .then(() => {
          onDeleted(chat.id);
          setVersion((v) => v + 1);
        })
        .catch((failure: unknown) => setError(errorText(failure)));
    });
  return (
    <div className="assistant-history">
      <p className="subtle">{t('assistantHistoryHint')}</p>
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
        {chats?.map((chat) => (
          <li
            key={chat.id}
            className={chat.id === openId ? 'current' : undefined}
          >
            <button
              type="button"
              className="assistant-history-open"
              disabled={busy}
              onClick={() => onOpen(chat)}
            >
              <strong>{chat.title || t('assistantHistoryUntitled')}</strong>
              <small>
                {new Date(chat.updated_at).toLocaleString()} ·{' '}
                {t('assistantHistoryTurns').replace(
                  '{count}',
                  String(chat.turns.length),
                )}
              </small>
            </button>
            <button
              type="button"
              className="icon-button"
              disabled={busy}
              aria-label={t('assistantHistoryDelete')}
              title={t('assistantHistoryDelete')}
              onClick={() => remove(chat)}
            >
              <Trash2 size={15} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A source line; web pages end in their address and open in a new tab. */
/**
 * A note that a question was answered without the web. It is kept with the
 * sources so the saved chat remembers it, but shown on its own.
 */
const isWebNote = (source: string) =>
  /^(Answered without web search|Ohne Websuche beantwortet):/.test(source);

function SourceLabel({ source }: { source: string }) {
  const page = source.match(/^(.*) — (https:\/\/\S+)$/);
  if (!page) return <>{source}</>;
  return (
    <a href={page[2]} target="_blank" rel="noopener noreferrer">
      {page[1] || page[2]}
    </a>
  );
}

/** How the assistant is built, in a few plain sentences. */
function AssistantInfo({ t }: { t: T }) {
  const steps = [
    'assistantInfoAsk',
    'assistantInfoContext',
    'assistantInfoWeb',
    'assistantInfoModel',
    'assistantInfoAnswer',
  ] as const;
  return (
    <div className="assistant-info">
      <p>{t('assistantInfoIntro')}</p>
      <ol>
        {steps.map((step) => (
          <li key={step}>{t(step)}</li>
        ))}
      </ol>
      <p className="hint">{t('assistantInfoPrivacy')}</p>
    </div>
  );
}
