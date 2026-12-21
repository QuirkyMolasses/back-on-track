import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
  Lock,
  Mic,
  Send,
  Settings2,
  Square,
  SquarePen,
  Volume2,
} from 'lucide-react';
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
  type AgentMemoryProposal,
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
  sending: 'assistantSending',
  waiting: 'assistantWaiting',
  speaking: 'assistantSpeaking',
} as const;

type Turn = {
  question: string;
  reply: { text: string; audio: Blob | null; sources: string[] };
};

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
  const [proposals, setProposals] = useState<AgentMemoryProposal[]>([]);
  const [text, setText] = useState('');
  const [preprompt, setPreprompt] = useState('');
  const [savedPreprompt, setSavedPreprompt] = useState(false);
  const [recording, setRecording] = useState<Blob | string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  // The question being answered and the reply so far, while it streams.
  const [draft, setDraft] = useState<{ question: string; text: string } | null>(
    null,
  );
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [phase, setPhase] = useState<'idle' | keyof typeof phaseStatus>('idle');
  const ready =
    memory.ready && !memory.saving && sources.ready && !sources.busy;
  const [error, setError] = useState('');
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

  async function send(voice?: Blob | string) {
    const signal = lifetime.current;
    if (!signal || phase !== 'idle' || !ready) return;
    let question = typeof voice === 'string' ? voice : text;
    if (!(voice instanceof Blob) && !question.trim()) return;
    setPhase(voice instanceof Blob ? 'transcribing' : 'sending');
    setError('');
    const typedPreprompt = preprompt;
    try {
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
        // Keep the transcript available for a retry if generating the reply fails.
        setRecording(question);
        setPhase('sending');
      }
      // Saving the instructions and gathering memory and documents are
      // independent, so they run at the same time.
      const [, approved, { sourceNames, excerpts }, settings] =
        await Promise.all([
          typedPreprompt.trim()
            ? persistPreprompt(typedPreprompt, signal)
            : undefined,
          memory.approved(),
          sources.approved(signal),
          readAgentSettings(account, encryptionKey),
        ]);
      const selected = contextForQuestion(
        excerpts,
        question,
        sourceNames,
        settings.contextLimit,
      );
      const asked = question;
      setDraft({ question: asked, text: '' });
      const result = await runAgent(
        account,
        encryptionKey,
        asked,
        approvedAgentContext(selected, approved),
        signal,
        () => setPhase('waiting'),
        (text) => {
          if (!signal.aborted) setDraft({ question: asked, text });
        },
      );
      if (signal.aborted) return;
      setTurns((current) => [
        ...current,
        {
          question,
          reply: {
            text: result.answer,
            audio: null,
            sources: [...new Set(selected.map(({ source }) => source))]
              .sort((a, b) => a - b)
              .map((source) => `[${source}] ${sourceNames.get(source)}`),
          },
        },
      ]);
      setProposals(result.proposals);
      if (voice !== undefined) setRecording(null);
      else setText('');
    } catch (error) {
      if (!signal.aborted) setError(errorText(error));
    } finally {
      if (!signal.aborted) {
        setDraft(null);
        setPhase('idle');
      }
    }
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
        setTurns((current) =>
          current.map((turn, position) =>
            position === index
              ? { ...turn, reply: { ...turn.reply, audio } }
              : turn,
          ),
        );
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
                setTurns([]);
                setProposals([]);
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
            onClick={() => onSettingsOpen(true)}
            aria-label={t('assistantSettings')}
            title={t('assistantSettings')}
          >
            <Settings2 size={18} />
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
                  {!!turn.reply.sources.length && (
                    <details>
                      <summary>{t('learnSources')}</summary>
                      <ul>
                        {turn.reply.sources.map((source) => (
                          <li key={source}>{source}</li>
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
