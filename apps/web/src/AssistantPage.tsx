import {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ArrowUp,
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
  RotateCcw,
  Volume2,
  Waypoints,
} from 'lucide-react';
import {
  askNotificationPermission,
  adoptTurns,
  chatRecord,
  closeConversations,
  conversationKey,
  latestBrief,
  newChat,
  addToTurn,
  runTurn,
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
import { QUESTION_LIMIT } from '../../../packages/domain/src/agent';
import {
  synthesizeAssistantReply,
  transcribeAssistantRecording,
} from './assistant-api';
import { aboutQuestion, answerInChat, gatherForQuestion } from './chat-answer';
import { recordMicrophone, recordingAsWav } from './assistant-audio';
import { courseFileTypes } from './course-documents';
import {
  AddedMessages,
  backToComposer,
  TooLong,
  tooLong,
} from './AddedMessages';
import { KnowledgeNotes } from './KnowledgeNotes';
import { AgentSteps } from './AgentSteps';
import { Markdown, StreamingMarkdown } from './Markdown';
import { ProjectProposalCard, QuestionCard } from './AssistantPlans';
import { answerQuestion, useQuestions } from './assistant-questions';
import {
  projectFromProposal,
  projectsForAgent,
  type AssistantQuestion,
  type ProjectProposal,
} from '../../../packages/domain/src/agent-plans';
import { AssistantDocumentCard } from './AssistantDocument';
import {
  readAgentSettings,
  hasAssistantPreprompt,
  saveAssistantPreprompt,
} from './assistant-store';
import { errorText, Field, Modal, type Confirm, type T } from './ui';
import { AssistantAccess } from './AssistantAccess';
import {
  AgentProposals,
  MovedMemories,
  useAgentMemory,
} from './AgentMemoryPanel';
import {
  agentScopeSchema,
  memoryAccess,
  type AgentScope,
} from '../../../packages/domain/src/agent';
import type { Project, Workspace } from '../../../packages/domain/src/index';
import { useAgentDocuments } from './AgentDocuments';
import {
  ChatSidebar,
  chatListOpenByDefault,
  chatsChanged,
  rememberChatList,
} from './ChatSidebar';
import { Mails } from './Mails';
import { openableDocuments } from './agent-desk';
import { approvedAgentContext, startingExcerpts } from './course-context';
import { AssistantSettings } from './AssistantSettings';
import {
  AssistantInfo,
  isWebNote,
  SourceLabel,
  SpokenReply,
} from './AssistantReplyParts';
import './course-learn.css';
import './assistant.css';

// Loaded when it is first opened, so the assistant itself starts faster.
const ExternalAgent = lazy(() =>
  import('./ExternalAgent').then((module) => ({
    default: module.ExternalAgent,
  })),
);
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
  const [external, setExternal] = useState(
    () => localStorage.getItem(AGENT_CHOICE) === 'external',
  );
  const chooseAgent = (choice: boolean) => {
    localStorage.setItem(AGENT_CHOICE, choice ? 'external' : 'assistant');
    setExternal(choice);
  };
  const [selected, setSelected] = useState(() => wantedScope() ?? 'personal');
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
        {(id, encryptionKey, onLock) =>
          external ? (
            <Suspense fallback={<p role="status">…</p>}>
              <ExternalAgent
                account={id}
                today={today}
                onAssistant={() => chooseAgent(false)}
                confirm={confirm}
                t={t}
              />
            </Suspense>
          ) : (
            <div
              className={`assistant-layout${chatsOpen ? ' chats-open' : ''}`}
            >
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
                scopeName={active?.name ?? t('agentPersonal')}
                scopeOptions={scopeOptions}
                onScope={setSelected}
                settingsOpen={settingsOpen}
                onSettingsOpen={setSettingsOpen}
                onExternal={() => chooseAgent(true)}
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
          )
        }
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
  /** Switches to the external agent. */
  onExternal: () => void;
  account: string;
  encryptionKey: CryptoKey;
  onLock: () => void;
  t: T;
  confirm: Confirm;
}) {
  // The general assistant knows every memory; a project's chat only its own
  // and the global ones.
  const memory = useAgentMemory(
    account,
    scope,
    encryptionKey,
    scope === 'personal' ? workspaces.map((workspace) => workspace.scope) : [],
  );
  const questions = useQuestions(usePrivateVault().controller);
  const sources = useAgentDocuments(account, scope, encryptionKey, confirm, t);
  const key = conversationKey(account, scope);
  const chat = useConversation(key);
  const { turns, draft, proposals, moves } = chat;
  const placeName = (place: string) =>
    place === 'global'
      ? t('agentGlobalMemory')
      : (workspaces.find((workspace) => workspace.scope === place)?.name ??
        t('agentPersonalMemory'));
  const vault = usePrivateVault().controller;
  const [infoOpen, setInfoOpen] = useState(false);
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
  const [preprompt, setPreprompt] = useState('');
  const [savedPreprompt, setSavedPreprompt] = useState(false);
  const [recording, setRecording] = useState<Blob | string | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const attachInput = useRef<HTMLInputElement>(null);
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
    else if (question) setText(backToComposer(question));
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
  }, [turns, phase, proposals, draft, chat.steps, chat.added, chat.asked]);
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

  function send(voice?: Blob | string, known: AssistantQuestion[] = questions) {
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
    // Words the user typed in this chat; only these may reach a search engine.
    const typedBefore = turns.flatMap(({ question }) =>
      question ? [question] : [],
    );
    // What the assistant knows about plans, as of sending.
    const askedOn = today;
    const knownProjects = projects;
    const earlierQuestions = known;
    const chatId = chat.chatId;
    const memoryPlaces = memoryAccess(
      scope,
      t('agentGlobalMemory'),
      workspaces.map((workspace) => ({
        scope: agentScopeSchema.parse(workspace.scope),
        name: workspace.name,
      })),
    );
    const brief = latestBrief(turns);
    const earlier = turns.map(({ question, reply }) => ({
      question: question ?? '',
      answer: reply.text,
    }));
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
        chatsChanged();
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
        // Saving the instructions, gathering memory and documents, opening
        // links and checking for the extension are independent: they run at once.
        const [
          ,
          approved,
          { sourceNames, sourceIds, excerpts },
          settings,
          gathered,
        ] = await Promise.all([
          typedPreprompt.trim()
            ? saveAssistantPreprompt(account, encryptionKey, typedPreprompt)
            : undefined,
          memory.approved(),
          sources.approved(signal),
          readAgentSettings(account, encryptionKey),
          gatherForQuestion({
            ...{ question, scope, typedBefore, signal, progress, t },
            vault: recordTo,
          }),
        ]);
        if (typedPreprompt.trim()) {
          setSavedPreprompt(true);
          setPreprompt('');
        }
        const selected = startingExcerpts(
          excerpts,
          question,
          sourceNames,
          settings.contextLimit,
        );
        return answerInChat({
          ...{ account, encryptionKey, scope, chatId, question, typedBefore },
          place: scopeName,
          earlier,
          ...{ sourceNames, gathered, signal, progress, t },
          vault: recordTo,
          context: {
            ...approvedAgentContext(selected, approved),
            memoryPlaces,
            today: askedOn,
            projects: projectsForAgent(knownProjects, askedOn),
          },
          questions: earlierQuestions,
          projects: knownProjects.filter(
            ({ id }) => scope === 'personal' || scope === `project:${id}`,
          ),
          documents: selected.map(({ source }) => source),
          things: openableDocuments(excerpts, selected, sourceNames, sourceIds),
          memories: memory.reachable(aboutQuestion(question, typedBefore)),
          brief,
        });
      },
    });
  }

  /** Sends a question, or adds to the one being answered. */
  function submit() {
    if (tooLong(text)) return;
    if (chat.phase === 'idle') return send();
    if (!chat.canAdd || !text.trim()) return;
    const outcome = addToTurn(key, text);
    if (outcome === 'added') {
      following.current = true;
      setText('');
    }
    setError(outcome === 'full' ? t('addedFull') : '');
  }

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

  /** Saves the answer to a follow-up question and continues the chat. */
  function reply(id: string, answer: string) {
    const stored = questions.find((question) => question.id === id);
    if (!vault || !stored) return;
    const { answered, saved } = answerQuestion(vault, stored, answer);
    saved.catch((failure: unknown) => setError(errorText(failure)));
    const message = t('assistantAnswerSent')
      .replace('{question}', () => stored.question)
      .replace('{answer}', () => answer)
      .slice(0, QUESTION_LIMIT);
    // While another answer is coming it is added to that one. If that is no
    // longer possible, the assistant gets it with the next message.
    if (chat.phase !== 'idle') {
      addToTurn(key, message);
      return;
    }
    send(
      message,
      // The list updates a moment later; send the answer already.
      questions.map((question) => (question.id === id ? answered : question)),
    );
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
    save: memory.save,
    undo: memory.undo,
  };
  const actions = useRef(handlers);
  actions.current = handlers;
  const saving = memory.saving;
  // The finished turns stay as they are while an answer streams in: only
  // the new text below them is drawn again.
  const history = useMemo(
    () => (
      <>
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
              <div className="assistant-reply">
                <Markdown text={turn.reply.text} />
              </div>
              {turn.reply.document && (
                <AssistantDocumentCard
                  document={turn.reply.document}
                  onSave={(file) => actions.current.upload(file)}
                  t={t}
                />
              )}
              {turn.reply.project && (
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
              )}
              {turn.reply.questions?.map((question) => (
                <QuestionCard
                  key={question.id}
                  text={question.text}
                  stored={questions.find(({ id }) => id === question.id)}
                  disabled={localPhase !== 'idle'}
                  onAnswer={(answer) =>
                    actions.current.reply(question.id, answer)
                  }
                  t={t}
                />
              ))}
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
              <AgentSteps
                steps={turn.reply.steps}
                brief={turn.reply.brief}
                t={t}
              />
              {turn.reply.audio ? (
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
              )}
              {turn.question && (
                <button
                  type="button"
                  className="text-button assistant-speak"
                  disabled={busy}
                  title={t('askAgainHint')}
                  onClick={() => actions.current.send(turn.question!)}
                >
                  <RotateCcw size={15} />
                  {t('askAgain')}
                </button>
              )}
            </div>
          </div>
        ))}
      </>
    ),
    [turns, busy, localPhase, questions, today, t, scopeName],
  );
  const live = (
    <>
      {!busy && (
        <Mails
          chatId={chat.chatId}
          onContinue={(message) => send(message)}
          t={t}
        />
      )}
      {draft && (
        <div className="assistant-turn">
          <div className="course-learn-message user">
            <strong className="sr-only">{t('learnYou')}</strong>
            <p>{draft.question}</p>
          </div>
          <AddedMessages added={chat.added} read={chat.addedRead} t={t} />
          <AgentSteps live steps={chat.steps} t={t} />
          {chat.asked.map(({ id, text }) => (
            <QuestionCard
              key={id}
              text={text}
              stored={questions.find((question) => question.id === id)}
              disabled={false}
              onAnswer={(answer) => reply(id, answer)}
              t={t}
            />
          ))}
          {draft.text && (
            <div className="course-learn-message assistant">
              <strong className="sr-only">{t('assistantReply')}</strong>
              <div className="assistant-reply">
                <StreamingMarkdown text={draft.text} />
              </div>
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
    </>
  );
  const review = (
    <>
      <MovedMemories
        moves={moves}
        placeName={placeName}
        t={t}
        disabled={busy || saving}
        onUndo={(move) =>
          void actions.current.undo(move).then((undone) => {
            if (undone)
              updateConversation(key, (current) => ({
                moves: current.moves.filter(({ id }) => id !== move.id),
              }));
          })
        }
      />
      {memory.error && (
        <p className="alert error" role="alert">
          {memory.error}
        </p>
      )}
      <AgentProposals
        proposals={proposals}
        placeName={placeName}
        t={t}
        disabled={busy || saving}
        onSave={(index) => {
          void actions.current.save(proposals[index]!).then((saved) => {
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
            {t('assistant')}
            <span>{scopeName}</span>
          </h1>
          <button
            type="button"
            className="secondary agent-switch"
            onClick={onExternal}
          >
            <Telescope size={15} /> {t('externalAgent')}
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
            accept={courseFileTypes}
            multiple
            hidden
            onChange={(event) => {
              sources.upload([...(event.target.files ?? [])], 'project');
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
            <label className="course-learn-input">
              <span className="sr-only">{t('assistantMessage')}</span>
              <textarea
                ref={input}
                rows={1}
                placeholder={t('assistantEmpty')}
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
            {canRecord ? t('assistantPrivacy') : t('assistantMicUnavailable')}
          </p>
        </div>
      </div>
      {knowledgeOpen && (
        <Modal title={t('knowledge')} onClose={() => setKnowledgeOpen(false)}>
          <KnowledgeNotes confirm={confirm} t={t} />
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
            placeName={placeName}
            busy={busy}
            confirm={confirm}
            t={t}
          />
        </Modal>
      )}
    </>
  );
}
