// Answers one question of a chat with everything the assistant can do. The
// general assistant and the project and course chats all go through here, so
// a new ability reaches every chat, including ones started long ago.
import { newQuestions } from '../../../packages/domain/src/project-routines';
import {
  AGENT_PLANS,
  type AssistantQuestion,
} from '../../../packages/domain/src/agent-plans';
import {
  chatHistory,
  withAdded,
  type AgentContext,
  type AgentScope,
  type OtherMemory,
} from '../../../packages/domain/src/agent';
import { linksInText } from '../../../packages/domain/src/web-links';
import type { MovedMemory } from './AgentMemoryPanel';
import type { Brief } from '../../../packages/domain/src/agent-brief';
import { agentDesk, type Openable } from './agent-desk';
import { moveAgentMemory, startingMemory } from './agent-memory';
import { recordApplications } from './applications';
import { readNoteBox } from './knowledge';
import { readOldChats } from './old-chats';
import { readLibrary } from './agent-library';
import { runAgent } from './assistant-api';
import {
  questionsForAgent,
  questionsWhileWorking,
  recordQuestions,
} from './assistant-questions';
import type { RunProgress, RunResult } from './assistant-runs';
import { EXTERNAL_PREPROMPT } from '../../../packages/domain/src/external-agent';
import type { Section } from '../../../packages/domain/src/long-document';
import type { PendingWork } from '../../../packages/domain/src/pending-work';
import type { ModelChoice } from './paid-models';
import type { PrivateVaultController } from './private-vault-controller';
import { readMail, recordMails } from './mails';
import { workInSteps } from './agent-loop';
import { readPages, type ReadPage } from './read-links';
import { webReaders, WebSearchProblem } from './web-search';
import type { T } from './ui';

/** The browser extensions paired with this account. */
const extensionIds = async (vault: PrivateVaultController | null) =>
  vault ? webReaders(vault) : [];

/**
 * The pages and files a question links to, opened by the paired browser
 * extension. Links that cannot be read come back as notes.
 */
async function linkedPages(
  vault: PrivateVaultController | null,
  urls: string[],
  signal: AbortSignal,
  t: T,
): Promise<{ pages: ReadPage[]; notes: string[] }> {
  if (!urls.length) return { pages: [], notes: [] };
  try {
    const { pages, failed } = await readPages(
      await extensionIds(vault),
      urls,
      signal,
      t,
      true,
    );
    return {
      pages,
      notes: failed.map(({ url, reason }) =>
        `${t('assistantLinkFailed')} ${url} (${reason})`.slice(0, 1_000),
      ),
    };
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
}

/** The question before often names what this one is about. */
export const aboutQuestion = (question: string, typedBefore: string[]) =>
  [question, ...typedBefore.slice(-2)].join('\n');

/** What can be fetched while memory and documents are still being read. */
export async function gatherForQuestion(options: {
  vault: PrivateVaultController | null;
  scope: AgentScope;
  chatId: string;
  question: string;
  typedBefore: string[];
  signal: AbortSignal;
  progress: RunProgress;
  t: T;
}) {
  const { vault, question, typedBefore, signal, progress, t } = options;
  // From now on the user can add to the question.
  progress.additions.open();
  const urls = linksInText(question);
  if (urls.length) progress.phase('reading');
  const [ids, linked, research, mail, notes, chats] = await Promise.all([
    extensionIds(vault).catch(() => []),
    linkedPages(vault, urls, signal, t),
    vault ? readLibrary(vault, aboutQuestion(question, typedBefore)) : null,
    vault ? readMail(vault, options.scope) : null,
    vault ? readNoteBox(vault, options.scope) : null,
    vault ? readOldChats(vault, options.scope, options.chatId) : [],
  ]);
  return { ids, linked, research, mail, notes, chats };
}

export async function answerInChat(options: {
  account: string;
  encryptionKey: CryptoKey;
  vault: PrivateVaultController | null;
  scope: AgentScope;
  chatId: string;
  /** The name of the project, course or assistant. */
  place: string;
  question: string;
  /** Words the user typed; only these may reach a search engine. */
  typedBefore: string[];
  /** This chat so far. */
  earlier: { question: string; answer: string }[];
  /** Memory, documents, places, plans: what this chat may see. */
  context: AgentContext;
  /** Earlier questions of the assistant this chat may see. */
  questions: AssistantQuestion[];
  documents: number[];
  /** Projects an application can belong to. */
  projects: { id: string; name: string }[];
  /** Documents and memories within reach (agent-desk.ts). */
  things: Openable[];
  memories: OtherMemory[];
  /** The long document it goes on with. */
  writing?: { title: string; sections: Section[] };
  /** The models it may choose from, where that is allowed. */
  models?: ModelChoice | null;
  /** Keeps the state of the work, to go on after an interruption. */
  keep?: (change: Partial<PendingWork>) => void;
  /** What the agent noted with its last answer in this chat. */
  brief?: Brief;
  sourceNames: Map<number, string>;
  gathered: Awaited<ReturnType<typeof gatherForQuestion>>;
  signal: AbortSignal;
  progress: RunProgress;
  t: T;
}): Promise<RunResult> {
  const { account, encryptionKey, vault, scope, question, typedBefore } =
    options;
  const { context, sourceNames, signal, progress, t } = options;
  const { ids, linked, research, mail, notes, chats } = options.gathered;
  const { steps } = progress;
  const otherMemory =
    scope === 'personal' ? startingMemory(options.memories) : [];
  const desk = agentDesk({
    things: [...options.things, ...(research?.things ?? []), ...chats],
    memories: options.memories,
    otherMemory,
    brief: options.brief,
  });
  const remembered =
    context.global.memory.length +
    context.project.memory.length +
    otherMemory.length;
  if (remembered) steps.add('memory', String(remembered));
  const documents = [...new Set(options.documents)].sort((a, b) => a - b);
  if (documents.length)
    steps.add(
      'documents',
      documents.map((source) => sourceNames.get(source)).join(', '),
    );
  if (research?.used.length) steps.add('library', research.used.join(', '));
  for (const { title, url } of linked.pages) steps.add('read', title || url);

  progress.phase('sending');
  const history = chatHistory(options.earlier, Boolean(options.brief));
  const questions = vault
    ? questionsWhileWorking({
        ...{ vault, scope, chatId: options.chatId },
        known: options.questions,
        asked: progress.asked,
      })
    : null;
  const { result, web, failure, ...work } = await workInSteps({
    questions,
    extensions: ids,
    pages: linked.pages,
    typed: [...typedBefore, question],
    fallback: question,
    writing: options.writing,
    models: options.models,
    progress: options.keep,
    grown: (added) => options.keep?.({ question: withAdded(question, added) }),
    additions: progress.additions,
    asked: question,
    ended: progress.ended,
    endless: progress.endless,
    notes,
    desk,
    steps,
    signal,
    read: (urls) => readPages(ids, urls, signal, t, true),
    phase: (phase) => {
      progress.phase(phase);
      progress.draft(question, '');
    },
    ask: (found) =>
      runAgent(
        account,
        encryptionKey,
        question,
        {
          questions: questionsForAgent(options.questions),
          ...context,
          ...found,
          ...(history.length && { history }),
          ...(research && { library: research.library }),
          ...(mail && { mail }),
          ...(vault && options.projects.length && { canApply: true as const }),
        },
        signal,
        () => progress.phase('waiting'),
        (answer) => progress.draft(question, answer),
        steps,
        options.models
          ? {
              instructions:
                options.models.settings.preprompt ?? EXTERNAL_PREPROMPT,
              models: options.models,
            }
          : undefined,
      ),
  });
  // Without any page from the web, the answer says why.
  const note =
    failure && !web.length
      ? t(
          failure.reason === 'extension'
            ? 'assistantWebNoExtension'
            : failure.reason === 'permission'
              ? 'assistantWebNoPermission'
              : 'assistantWebFailed',
        ) + (failure.detail ? ` (${failure.detail})` : '')
      : '';
  const moved: MovedMemory[] = [];
  for (const move of result.moves) {
    signal.throwIfAborted();
    // One that changed meanwhile simply stays where it is.
    await moveAgentMemory(account, encryptionKey, move).then(
      (undo) => moved.push({ ...move, undo }),
      () => {},
    );
  }
  signal.throwIfAborted();
  // Prepared in the background; the overview asks before anything is sent.
  if (vault && result.applications.length)
    await recordApplications(
      vault,
      result.applications,
      [
        ...[question, ...typedBefore, ...work.added]
          .flatMap((text) => linksInText(text))
          .map((url) => ({ text: '', url })),
        ...web.map(({ title, url }) => ({ text: title, url })),
        ...work.links.flatMap(({ title, url, links = [] }) => [
          { text: title, url },
          ...links,
        ]),
      ],
      options.projects,
    );
  // They wait for the user below the chat and on the overview.
  if (vault)
    await recordMails(
      vault,
      result.emails,
      { scope, chatId: options.chatId, place: options.place },
      {
        typed: [...typedBefore, question, ...work.added],
        pages: [...web, ...work.links],
      },
    );
  return {
    question,
    answer: result.answer,
    proposals: result.proposals,
    moves: moved,
    ...(result.brief && { brief: result.brief }),
    ...(result.document && { document: result.document }),
    ...(result.project && { project: result.project }),
    // Questions are kept with their answers in the encrypted vault.
    ...(vault && {
      questions: [
        ...questions!.mine(),
        ...(await recordQuestions(
          vault,
          scope,
          options.chatId,
          newQuestions(
            result.questions,
            questions!.mine().map(({ text }) => text),
          ),
        )),
      ].slice(0, AGENT_PLANS.questions),
    }),
    sources: [
      ...documents.map((source) => `[${source}] ${sourceNames.get(source)}`),
      ...[
        ...new Map(
          [...work.links, ...web].map(({ title, url }) => [
            url,
            `${title.slice(0, 200)} — ${url}`,
          ]),
        ).values(),
      ].filter((source) => source.length <= 1_000),
      ...(research?.used ?? []).map(
        (title) => `${t('externalAgent')}: ${title}`,
      ),
      // Links or the web left out: say why, next to the sources.
      ...linked.notes,
      ...(note ? [note.slice(0, 1_000)] : []),
    ].slice(0, 100),
  };
}
