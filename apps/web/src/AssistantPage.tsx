import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
  Bot,
  FlaskConical,
  Telescope,
  PanelLeftOpen,
  Paperclip,
  X,
  Info,
  Lock,
  Mic,
  Send,
  Settings2,
  Square,
  SquarePen,
  Volume2,
  Waypoints,
} from 'lucide-react';
import {
  askNotificationPermission,
  adoptTurns,
  chatRecord,
  closeConversations,
  conversationKey,
  openChat,
  newChat,
  stopTurn,
  clearWantedScope,
  showConversation,
  wantedScope,
  updateConversation,
  updateTurn,
  type Turn,
  useConversation,
} from './assistant-runs';
import { usePrivateVault } from './PrivateVault';
import { onVaultContent } from './vault-changes';
import { z } from 'zod';
import { assistantChatSchema } from '../../../packages/domain/src/assistant-chats';
import { synthesizeAssistantReply } from './assistant-api';
import { recordMicrophone } from './assistant-audio';
import { courseFileTypes } from './course-documents';
import { backToComposer, TooLong, tooLong } from './AddedMessages';
import { MemoryNotes } from './MemoryNotes';
import { answerCard, chosenReach, submitMessage } from './chat-actions';
import {
  ChatTurn,
  EarlierQuestions,
  LiveTurn,
  MemoryReview,
  MessageField,
  pictures,
  usePhotos,
} from './ChatParts';
import { ModelBar } from './ExternalSettings';
import { mayUsePaid } from '../../../packages/domain/src/chat-models';
import { ask } from './ask';
import { ExperimentalChat } from './ExperimentalChat';
import { SideChat } from './SideChat';
import { FairUseWarning } from './FairUse';
import { ProjectProposalCard } from './AssistantPlans';
import { useQuestions } from './assistant-questions';
import {
  projectFromProposal,
  type AssistantQuestion,
  type ProjectProposal,
} from '../../../packages/domain/src/agent-plans';
import {
  readPrepromptForSend,
  saveAssistantPreprompt,
} from './assistant-store';
import { errorText, Field, Modal, type Confirm, type T } from './ui';
import { AssistantAccess } from './AssistantAccess';
import {
  agentScopeSchema,
  type AgentScope,
} from '../../../packages/domain/src/agent';
import type { Project, Workspace } from '../../../packages/domain/src/index';
import { useAgentDocuments } from './AgentDocuments';
import {
  ChatSidebar,
  chatListOpenByDefault,
  rememberChatList,
} from './ChatSidebar';
import { chatsChanged } from './chats-changed';
import { Mails } from './Mails';
import { ChatReminders } from './Reminders';
import { AssistantSettings } from './AssistantSettings';
import { AssistantInfo, SpokenReply } from './AssistantReplyParts';
import './course-learn.css';
import './assistant.css';

const AGENT_CHOICE = 'back-on-track:assistant-agent';

export function AssistantPage({
  account,
  onSettings,
  t,
  confirm,
  workspace,
  today,
  onCreateProject,
}: {
  account?: string;
  onSettings: () => void;
  t: T;
  confirm: Confirm;
  workspace: Pick<Workspace, 'projects' | 'courses'>;
  today: string;
  /** Adds a project to the workspace; false if it could not be saved. */
  onCreateProject: (project: Project) => boolean;
}) {
  const [selected, select] = useState(
    () =>
      wantedScope() ??
      (localStorage.getItem(AGENT_CHOICE) === 'external'
        ? 'external'
        : 'personal'),
  );
  const setSelected = (scope: string) => {
    localStorage.setItem(
      AGENT_CHOICE,
      scope === 'external' ? 'external' : 'assistant',
    );
    select(scope);
  };
  useEffect(clearWantedScope, []);
  // Kept here so the dialog stays open when switching scope remounts the turn.
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [chatsOpen, setChatsOpen] = useState(chatListOpenByDefault);
  const showChats = (open: boolean) => {
    rememberChatList(open);
    setChatsOpen(open);
  };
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
  const external = selected === 'external';
  const scope = agentScopeSchema.parse(
    external ? 'external' : (active?.scope ?? 'personal'),
  );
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
          <div className={`assistant-layout${chatsOpen ? ' chats-open' : ''}`}>
            {chatsOpen && (
              <ChatSidebar
                account={id}
                scope={scope}
                scopeNames={
                  new Map(
                    [...projects, ...courses].map(({ scope, name }) => [
                      scope,
                      name,
                    ]),
                  )
                }
                onScope={setSelected}
                onClose={() => showChats(false)}
                t={t}
                confirm={confirm}
              />
            )}
            <AssistantTurn
              key={scope}
              chatsOpen={chatsOpen}
              onChatsOpen={() => showChats(true)}
              scope={scope}
              scopeName={
                external
                  ? t('externalAgent')
                  : (active?.name ?? t('agentPersonal'))
              }
              scopeOptions={scopeOptions}
              onScope={setSelected}
              settingsOpen={settingsOpen}
              onSettingsOpen={setSettingsOpen}
              onExternal={() => setSelected(external ? 'personal' : 'external')}
              account={id}
              encryptionKey={encryptionKey}
              t={t}
              onLock={onLock}
              confirm={confirm}
              projects={workspace.projects ?? []}
              workspaces={[...projects, ...courses]}
              today={today}
              onCreateProject={onCreateProject}
            />
          </div>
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
  reading: 'assistantReadingLinks',
  searching: 'assistantSearching',
  sending: 'assistantSending',
  waiting: 'assistantWaiting',
  speaking: 'assistantSpeaking',
} as const;

function AssistantTurn({
  chatsOpen,
  onChatsOpen,
  scope,
  scopeName,
  scopeOptions,
  onScope,
  settingsOpen,
  onSettingsOpen,
  onExternal,
  account,
  encryptionKey,
  onLock,
  t,
  confirm,
  projects,
  workspaces,
  today,
  onCreateProject,
}: {
  projects: Project[];
  /** All projects and courses, each with a memory of its own. */
  workspaces: { scope: string; name: string }[];
  today: string;
  onCreateProject: (project: Project) => boolean;
  chatsOpen: boolean;
  onChatsOpen: () => void;
  scope: AgentScope;
  scopeName: string;
  scopeOptions: ReactNode;
  onScope: (scope: string) => void;
  settingsOpen: boolean;
  onSettingsOpen: (open: boolean) => void;
  /** Switches between the assistant and the external agent. */
  onExternal: () => void;
  account: string;
  encryptionKey: CryptoKey;
  onLock: () => void;
  t: T;
  confirm: Confirm;
}) {
  const external = scope === 'external';
  const questions = useQuestions(usePrivateVault().controller).filter(
    (question) => !mayUsePaid(scope) || question.scope === scope,
  );
  const sources = useAgentDocuments(account, scope, encryptionKey, confirm, t);
  const key = conversationKey(account, scope);
  const chat = useConversation(key);
  const { turns, draft, remembered } = chat;
  const placeName = (place: string) =>
    place === 'global'
      ? t('agentGlobalMemory')
      : (workspaces.find((workspace) => workspace.scope === place)?.name ??
        t('agentPersonalMemory'));
  const vault = usePrivateVault().controller;
  const [infoOpen, setInfoOpen] = useState(false);
  /** The chat the experimental one was opened beside. */
  const [experiment, setExperiment] = useState<string | null>(null);
  const [knowledgeOpen, setKnowledgeOpen] = useState(false);
  // Answers finishing in this conversation need no notice while it is shown.
  // The open chat goes on where another device left it.
  useEffect(() => {
    if (!vault) return;
    const read = () =>
      void vault
        .peek('/api/assistant/chats')
        .then((raw) =>
          z
            .object({ chats: z.array(assistantChatSchema) })
            .parse(raw)
            .chats.forEach(adoptTurns),
        )
        .catch(() => {});
    read();
    return onVaultContent(vault, read);
  }, [vault]);
  useEffect(() => {
    showConversation(key);
    return () => showConversation(null);
  }, [key]);
  const [text, setText] = useState('');
  /** What is typed in the settings and not saved yet. */
  const [preprompt, setPreprompt] = useState<string | null>(null);
  const [savedPreprompt, setSavedPreprompt] = useState<string | null>(null);
  const [recording, setRecording] = useState<Blob | string | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const attachInput = useRef<HTMLInputElement>(null);
  const attachPhotos = usePhotos(text, setText, t);
  const attached = (sources.documents ?? []).filter(({ id }) =>
    sources.selected.includes(id),
  );
  // Recording, saving and speaking belong to this page; answering a
  // question runs on in the background (see assistant-runs).
  const [localPhase, setPhase] = useState<
    'idle' | 'opening' | 'recording' | 'saving' | 'speaking'
  >('idle');
  const phase: 'idle' | keyof typeof phaseStatus =
    localPhase !== 'idle' ? localPhase : chat.phase;
  const ready = sources.ready && !sources.busy;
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
    else if (question) setText(backToComposer(question));
  }, [chat.failed, key]);
  const stop = useRef<(() => void) | null>(null);
  const lifetime = useRef<AbortSignal>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    void readPrepromptForSend(account, encryptionKey)
      .then((saved) => {
        if (!controller.signal.aborted) setSavedPreprompt(saved);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setError(errorText(error));
      });
    return () => controller.abort();
  }, [account, encryptionKey]);

  // The log follows new text only while the user is at its end: reading
  // further up is not interrupted by each streamed word. A new question
  // (or another chat) always shows the end.
  const following = useRef(true);
  const asked = draft?.question;
  useEffect(() => {
    following.current = true;
  }, [asked, chat.chatId]);
  useEffect(() => {
    const element = log.current;
    if (element && following.current) element.scrollTop = element.scrollHeight;
  }, [turns, phase, remembered, draft, chat.steps, chat.added, chat.asked]);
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
    setSavedPreprompt(value.trim());
    setPreprompt(null);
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

  /** What every question here is asked with, also in the side chat. */
  const asking = {
    ...{ account, encryptionKey, vault, scope, scopeName, t, today },
    projects: external
      ? []
      : projects.filter(
          ({ id }) => scope === 'personal' || scope === `project:${id}`,
        ),
    workspaces: external ? [] : workspaces,
    reach: chosenReach(sources),
  };

  function send(voice?: Blob | string, known: AssistantQuestion[] = questions) {
    if (phase !== 'idle' || !ready) return;
    const typed = voice ?? text;
    if (typeof typed === 'string' && !typed.trim()) return;
    askNotificationPermission();
    const typedPreprompt = preprompt;
    // The composer empties right away; a failed run hands the input back.
    if (voice !== undefined) setRecording(null);
    else setText('');
    setError('');
    ask(key, {
      ...asking,
      question: typed,
      questions: known,
      meanwhile: async () => {
        // Emptied by the way, it stays; removing it has a button.
        if (!typedPreprompt?.trim()) return;
        await saveAssistantPreprompt(account, encryptionKey, typedPreprompt);
        setSavedPreprompt(typedPreprompt.trim());
        setPreprompt(null);
      },
    });
  }

  const submit = () =>
    submitMessage({
      ...{ key, chat, text, t, problem: setError },
      send: () => send(),
      added: () => {
        following.current = true;
        setText('');
      },
    });

  /** Changes a finished turn and saves the chat again. */
  async function keepTurn(index: number, change: Partial<Turn['reply']>) {
    const updated = updateTurn(key, index, change);
    if (!vault) return;
    try {
      await vault.api(
        '/api/assistant/chats',
        'PUT',
        chatRecord(scope, updated),
      );
      chatsChanged();
    } catch (failure) {
      setError(errorText(failure));
    }
  }

  function createProject(index: number, proposal: ProjectProposal) {
    const project = projectFromProposal(proposal, today);
    if (!onCreateProject(project)) {
      setError(t('projectInvalid'));
      return;
    }
    void keepTurn(index, { project: proposal, projectStatus: 'created' });
  }

  const reply = (id: string, answer: string | null) =>
    answerCard({
      ...{ key, chat, vault, questions, id, answer, t },
      send,
      problem: setError,
    });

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
  // Handlers read through a ref so the message list below can be kept
  // between renders: typing re-renders the page on every key, and long
  // chats made the composer and scrolling lag.
  const handlers = {
    upload: (file: File) => void sources.upload([file], 'project'),
    createProject,
    keepTurn,
    reply,
    send: (question: string) => send(question),
    speak,
  };
  const actions = useRef(handlers);
  actions.current = handlers;
  // The same functions on every render, so finished turns are not drawn again.
  const shared = useRef({
    upload: (file: File) => actions.current.upload(file),
    reply: (id: string, answer: string | null) =>
      actions.current.reply(id, answer),
    send: (question: string) => actions.current.send(question),
  });
  // The finished turns stay as they are while an answer streams in: only
  // the new text below them is drawn again.
  const history = useMemo(() => {
    const readAloud = (turn: Turn, index: number) =>
      turn.reply.audio ? (
        <SpokenReply audio={turn.reply.audio} t={t} />
      ) : (
        <button
          type="button"
          className="text-button assistant-speak"
          disabled={busy}
          onClick={() => void actions.current.speak(index)}
        >
          <Volume2 size={15} />
          {t('assistantReadAloud')}
        </button>
      );
    return (
      <>
        {!turns.length && (
          <div className="course-learn-welcome">
            <p className="course-learn-welcome-title">{scopeName}</p>
            <p className="course-learn-empty">{t('assistantEmpty')}</p>
          </div>
        )}
        {turns.map((turn, index) => (
          <div className="assistant-turn" key={index}>
            <ChatTurn
              turn={turn}
              index={index}
              label={t('assistantReply')}
              sourcesLabel={t('learnSources')}
              questions={questions}
              answering={localPhase === 'idle'}
              again
              againDisabled={busy}
              onSave={shared.current.upload}
              onAnswer={shared.current.reply}
              onAgain={shared.current.send}
              extra={(place, turn, index) =>
                place === 'proposal'
                  ? turn.reply.project && (
                      <ProjectProposalCard
                        proposal={turn.reply.project}
                        status={turn.reply.projectStatus}
                        today={today}
                        disabled={busy}
                        onCreate={(proposal) =>
                          actions.current.createProject(index, proposal)
                        }
                        onDismiss={() =>
                          void actions.current.keepTurn(index, {
                            projectStatus: 'dismissed',
                          })
                        }
                        t={t}
                      />
                    )
                  : readAloud(turn, index)
              }
              t={t}
            />
          </div>
        ))}
      </>
    );
  }, [turns, busy, localPhase, questions, today, t, scopeName]);
  const live = (
    <>
      {!busy && (
        <>
          <Mails
            chatId={chat.chatId}
            onContinue={(message) => send(message)}
            t={t}
          />
          <ChatReminders chatId={chat.chatId} today={today} t={t} />
        </>
      )}
      {draft && (
        <div className="assistant-turn">
          <LiveTurn
            chat={chat}
            label={t('assistantReply')}
            questions={questions}
            onAnswer={reply}
            t={t}
          />
        </div>
      )}
      {busy && !draft?.text && (
        <p className="course-learn-typing" role="status">
          <span aria-hidden="true" />
          {t(phaseStatus[phase])}
        </p>
      )}
    </>
  );
  const review = (
    <>
      <EarlierQuestions {...{ turns, questions, t }} onAnswer={reply} />
      <MemoryReview
        conversationKey={key}
        chat={chat}
        vault={vault}
        busy={busy}
        t={t}
      />
    </>
  );
  return (
    <>
      <div className={`assistant-chat${turns.length ? '' : ' empty'}`}>
        <header className="course-learn-topbar">
          {!chatsOpen && (
            <button
              type="button"
              className="course-learn-icon"
              onClick={onChatsOpen}
              aria-label={t('assistantChatsShow')}
              title={t('assistantChatsShow')}
            >
              <PanelLeftOpen size={17} />
            </button>
          )}
          <h1 className="assistant-title">
            {external ? scopeName : t('assistant')}
            <span>{external ? t('externalSubtitle') : scopeName}</span>
          </h1>
          <button
            type="button"
            className="secondary agent-switch"
            onClick={onExternal}
          >
            {external ? <Bot size={15} /> : <Telescope size={15} />}{' '}
            {t(external ? 'externalToAssistant' : 'externalAgent')}
          </button>
          <button
            type="button"
            className="secondary agent-switch"
            aria-pressed={experiment !== null}
            title={t('experimentOpen')}
            onClick={() =>
              setExperiment(experiment === null ? chat.chatId : null)
            }
          >
            <FlaskConical size={15} /> {t('experiment')}
          </button>
          {turns.length > 0 && (
            <button
              type="button"
              className="course-learn-icon"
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
        <ModelBar
          {...{ account, encryptionKey, scope, chat, t }}
          busy={phase !== 'idle'}
        />
        <FairUseWarning account={account} t={t} />
        <div
          ref={log}
          onScroll={(event) => {
            const element = event.currentTarget;
            following.current =
              element.scrollHeight - element.scrollTop - element.clientHeight <
              80;
          }}
          className="course-learn-log"
          role="log"
          aria-label={t('assistant')}
          aria-live="polite"
          aria-busy={!!draft?.text}
        >
          <div className="course-learn-thread">
            {history}
            {live}
            {review}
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
          {sources.error && (
            <p className="alert error course-learn-error" role="alert">
              {sources.error}
            </p>
          )}
          {attached.length > 0 && (
            <ul
              className="assistant-attached"
              aria-label={t('assistantAttached')}
            >
              {attached.map((document) => (
                <li key={document.id}>
                  <Paperclip size={13} />
                  <span>{document.name}</span>
                  <button
                    type="button"
                    className="icon-button"
                    disabled={busy}
                    onClick={() =>
                      sources.setSelected((current) =>
                        current.filter((id) => id !== document.id),
                      )
                    }
                    aria-label={`${t('assistantAttachedRemove')}: ${document.name}`}
                    title={t('assistantAttachedRemove')}
                  >
                    <X size={13} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <input
            ref={attachInput}
            type="file"
            accept={`${courseFileTypes},image/*`}
            multiple
            hidden
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              const photos = pictures(files);
              if (photos.length) void attachPhotos.add(photos);
              const documents = files.filter((file) => !photos.includes(file));
              if (documents.length) sources.upload(documents, 'project');
              event.target.value = '';
            }}
          />
          <TooLong text={text} t={t} />
          <form
            className="course-learn-composer"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <MessageField
              field={input}
              value={text}
              onChange={setText}
              attached={attachPhotos}
              placeholder={t(external ? 'externalEmpty' : 'assistantEmpty')}
              t={t}
            />
            <button
              type="button"
              className="course-learn-icon"
              disabled={busy || !!sources.busy}
              onClick={() => attachInput.current?.click()}
              aria-label={t('assistantAttach')}
              title={t('assistantAttach')}
            >
              <Paperclip size={17} />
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
            {draft && chat.phase !== 'idle' && (
              <button
                type="button"
                className="course-learn-send"
                aria-label={t('learnStop')}
                title={t('learnStop')}
                onClick={() => {
                  const asked = stopTurn(key);
                  if (asked) setText(backToComposer(asked));
                }}
              >
                <Square size={14} fill="currentColor" />
              </button>
            )}
            <button
              type="submit"
              className="course-learn-send"
              disabled={
                !text.trim() || tooLong(text) || (busy ? !chat.canAdd : !ready)
              }
              aria-label={t(chat.canAdd ? 'addedSend' : 'assistantSend')}
              title={t(chat.canAdd ? 'addedSend' : 'assistantSend')}
            >
              <ArrowUp size={18} />
            </button>
          </form>
          <p className="course-learn-hint">
            {t(
              external
                ? 'externalHint'
                : canRecord
                  ? 'assistantPrivacy'
                  : 'assistantMicUnavailable',
            )}
          </p>
        </div>
      </div>
      <SideChat
        log={log}
        chatKey={key}
        main={chat}
        asking={asking}
        questions={questions}
        ready={ready}
        onSave={shared.current.upload}
        t={t}
      />
      {experiment !== null && (
        <ExperimentalChat
          chatKey={key}
          main={chat}
          openedAt={experiment}
          question={{ ...asking, questions }}
          ready={ready}
          onSave={shared.current.upload}
          onClose={() => setExperiment(null)}
          t={t}
        />
      )}
      {knowledgeOpen && (
        <Modal title={t('knowledge')} onClose={() => setKnowledgeOpen(false)}>
          <MemoryNotes
            scope={scope}
            placeName={placeName}
            onTidy={() => {
              setKnowledgeOpen(false);
              send(t('memoryTidyTask'));
            }}
            onChat={(chat) => {
              setKnowledgeOpen(false);
              // A chat of a removed workspace opens in the personal one.
              const home =
                chat.scope === 'external' ||
                workspaces.some((place) => place.scope === chat.scope)
                  ? chat.scope
                  : 'personal';
              openChat(conversationKey(account, home), chat);
              onScope(home);
            }}
            anyChat
            confirm={confirm}
            t={t}
          />
        </Modal>
      )}
      {infoOpen && (
        <Modal
          title={t('assistantInfoTitle')}
          onClose={() => setInfoOpen(false)}
        >
          <AssistantInfo t={t} />
        </Modal>
      )}
      {settingsOpen && (
        <Modal
          title={t('assistantSettings')}
          onClose={() => onSettingsOpen(false)}
          className="assistant-settings-dialog"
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
            busy={busy}
            t={t}
          />
        </Modal>
      )}
    </>
  );
}
