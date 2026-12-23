import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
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
} from 'lucide-react';
import { z } from 'zod';
import {
  askNotificationPermission,
  chatRecord,
  closeConversations,
  conversationKey,
  newChat,
  runTurn,
  showConversation,
  updateConversation,
  updateTurn,
  type Turn,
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
  searchWithExtension,
  WebSearchProblem,
  readLinksWithExtension,
} from './web-search';
import {
  searchQueryFrom,
  type WebSource,
} from '../../../packages/domain/src/web-search';
import {
  linksInText,
  WEB_LINKS,
  type LinkedPage,
} from '../../../packages/domain/src/web-links';
import { courseFileTypes, extractCourseDocument } from './course-documents';
import { Markdown } from './Markdown';
import { ProjectProposalCard, QuestionCard } from './AssistantPlans';
import {
  answerQuestion,
  questionsForAgent,
  recordQuestions,
  useQuestions,
} from './assistant-questions';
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
import type { Project, Workspace } from '../../../packages/domain/src/index';
import { AgentDocuments, useAgentDocuments } from './AgentDocuments';
import {
  ChatSidebar,
  chatListOpenByDefault,
  chatsChanged,
  rememberChatList,
} from './ChatSidebar';
import { approvedAgentContext, contextForQuestion } from './course-context';
import './course-learn.css';
import './assistant.css';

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
  const [selected, setSelected] = useState('personal');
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
              projects={workspace.projects ?? []}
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
  account,
  encryptionKey,
  onLock,
  t,
  confirm,
  projects,
  today,
  onCreateProject,
}: {
  projects: Project[];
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
  account: string;
  encryptionKey: CryptoKey;
  onLock: () => void;
  t: T;
  confirm: Confirm;
}) {
  const memory = useAgentMemory(account, scope, encryptionKey);
  const questions = useQuestions(usePrivateVault().controller);
  const sources = useAgentDocuments(account, scope, encryptionKey, confirm, t);
  const key = conversationKey(account, scope);
  const chat = useConversation(key);
  const { turns, draft, proposals } = chat;
  const vault = usePrivateVault().controller;
  const [infoOpen, setInfoOpen] = useState(false);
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
    const ids = await extensionIds();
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

  /**
   * The pages and files a question links to, opened by the paired browser
   * extension. Links that cannot be read come back as notes.
   */
  async function linkedPages(
    urls: string[],
    signal: AbortSignal,
  ): Promise<{ pages: LinkedPage[]; notes: string[] }> {
    if (!urls.length) return { pages: [], notes: [] };
    let results;
    try {
      results = await readLinksWithExtension(
        await extensionIds(),
        urls,
        signal,
      );
    } catch (error) {
      if (!(error instanceof WebSearchProblem)) throw error;
      const note =
        t(
          error.reason === 'extension'
            ? 'assistantLinksNoExtension'
            : error.reason === 'permission'
              ? 'assistantLinksNoPermission'
              : 'assistantLinksFailed',
        ) + (error.detail ? ` (${error.detail})` : '');
      return { pages: [], notes: [note.slice(0, 1_000)] };
    }
    const pages: LinkedPage[] = [];
    const notes: string[] = [];
    const failed = (url: string, reason: string) =>
      notes.push(
        `${t('assistantLinkFailed')} ${url} (${reason})`.slice(0, 1_000),
      );
    for (const result of results) {
      if ('error' in result) {
        failed(result.url, result.error);
        continue;
      }
      if ('text' in result) {
        pages.push(result);
        continue;
      }
      // PDF and Word files are read here, like an uploaded document.
      const name =
        decodeURIComponent(
          new URL(result.url).pathname.split('/').pop() ?? '',
        ).slice(0, 200) || `link.${result.file.type}`;
      try {
        const bytes = Uint8Array.from(atob(result.file.data), (char) =>
          char.charCodeAt(0),
        );
        const file = new File(
          [bytes],
          name.toLowerCase().endsWith(`.${result.file.type}`)
            ? name
            : `${name}.${result.file.type}`,
        );
        const text = await extractCourseDocument(file, signal, t);
        pages.push({
          title: name.slice(0, 300),
          url: result.url,
          text: text.slice(0, WEB_LINKS.pageChars),
        });
      } catch (error) {
        signal.throwIfAborted();
        failed(result.url, errorText(error));
      }
    }
    return { pages, notes };
  }

  /** The browser extensions paired with this account. */
  async function extensionIds() {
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
      // The paired extensions from this device's copy: no need to wait for
      // the sync queue before asking the question.
      .safeParse(
        vault
          ? await vault
              .peek('/api/integration')
              .catch(() => vault.api('/api/integration', 'GET'))
          : null,
      );
    return integration.success
      ? integration.data.connections.flatMap((row) =>
          row.extension_id && !row.revoked ? [row.extension_id] : [],
        )
      : [];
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
        const urls = linksInText(question);
        if (urls.length) progress.phase('reading');
        // Saving the instructions, gathering memory and documents, opening
        // links and checking for the extension are independent: they run at once.
        const [, approved, { sourceNames, excerpts }, settings, ids, linked] =
          await Promise.all([
            typedPreprompt.trim()
              ? saveAssistantPreprompt(account, encryptionKey, typedPreprompt)
              : undefined,
            memory.approved(),
            sources.approved(signal),
            readAgentSettings(account, encryptionKey),
            extensionIds().catch(() => []),
            linkedPages(urls, signal),
          ]);
        const links = linked.pages;
        if (urls.length) progress.phase('sending');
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
        const ask = (web: WebSource[], canSearch: boolean) =>
          runAgent(
            account,
            encryptionKey,
            question,
            {
              ...approvedAgentContext(selected, approved),
              ...(web.length && { web }),
              ...(canSearch && { canSearch: true as const }),
              ...(links.length && { links }),
              today: askedOn,
              projects: projectsForAgent(knownProjects, askedOn),
              questions: questionsForAgent(earlierQuestions),
            },
            signal,
            () => progress.phase('waiting'),
            (answer) => progress.draft(question, answer),
          );
        // The agent decides whether the web is needed; it may ask once.
        let result = await ask([], ids.length > 0);
        let found: { results: WebSource[]; note: string } = {
          results: [],
          note: '',
        };
        if (result.search) {
          progress.phase('searching');
          progress.draft(question, '');
          found = await webResults(
            searchQueryFrom(
              result.search,
              [...typedBefore, question],
              question,
            ),
            signal,
          );
          progress.phase('sending');
          result = await ask(found.results, false);
        }
        const web = found.results;
        return {
          question,
          answer: result.answer,
          proposals: result.proposals,
          ...(result.document && { document: result.document }),
          ...(result.project && { project: result.project }),
          // Questions are kept with their answers in the encrypted vault.
          ...(result.questions.length &&
            recordTo && {
              questions: await recordQuestions(
                recordTo,
                scope,
                chatId,
                result.questions,
              ),
            }),
          sources: [
            ...[...new Set(selected.map(({ source }) => source))]
              .sort((a, b) => a - b)
              .map((source) => `[${source}] ${sourceNames.get(source)}`),
            ...[...links, ...web]
              .map(({ title, url }) => `${title.slice(0, 200)} — ${url}`)
              .filter((source) => source.length <= 1_000),
            // Links or the web left out: say why, next to the sources.
            ...linked.notes,
            ...(found.note ? [found.note] : []),
          ],
        };
      },
    });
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
  async function reply(id: string, answer: string) {
    const stored = questions.find((question) => question.id === id);
    if (!vault || !stored) return;
    let answered: AssistantQuestion;
    try {
      answered = await answerQuestion(vault, stored, answer);
    } catch (failure) {
      setError(errorText(failure));
      return;
    }
    send(
      t('assistantAnswerSent')
        .replace('{question}', () => stored.question)
        .replace('{answer}', () => answer)
        .slice(0, ASSISTANT_TEXT_LIMIT),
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
    speak,
    save: memory.save,
  };
  const actions = useRef(handlers);
  actions.current = handlers;
  const saving = memory.saving;
  const thread = useMemo(
    () => (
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
                  disabled={busy}
                  onAnswer={(answer) =>
                    void actions.current.reply(question.id, answer)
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
                <div className="assistant-reply">
                  <Markdown text={draft.text} />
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
        <AgentProposals
          proposals={proposals}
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
      </div>
    ),
    [
      turns,
      draft,
      busy,
      phase,
      proposals,
      questions,
      today,
      t,
      scopeName,
      saving,
      key,
    ],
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
          {thread}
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
                // Typing goes on while an answer is coming; sending waits.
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
          <dt>{t('assistantChatModel')}</dt>
          <dd>{models?.chat ?? t('assistantModelUnknown')}</dd>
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

/**
 * A note that a question was answered without the web. It is kept with the
 * sources so the saved chat remembers it, but shown on its own.
 */
const isWebNote = (source: string) =>
  /^(Answered without web search|Ohne Websuche beantwortet|Links? (not read|nicht gelesen)):/.test(
    source,
  );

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
    'assistantInfoLinks',
    'assistantInfoWeb',
    'assistantInfoModel',
    'assistantInfoAnswer',
    'assistantInfoPlans',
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
