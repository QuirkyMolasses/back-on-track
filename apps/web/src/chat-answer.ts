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
  type AgentContext,
  type AgentScope,
} from '../../../packages/domain/src/agent';
import {
  namedPhotos,
  PHOTOS,
  photosIn,
  withoutPhotos,
} from '../../../packages/domain/src/photos';
import { readPhoto } from './photos';
import { linksInText } from '../../../packages/domain/src/web-links';
import type { Brief } from '../../../packages/domain/src/agent-brief';
import { ANSWER_LIMIT } from '../../../packages/domain/src/agent';
import { agentDesk } from './agent-desk';
import type { ContextPlan } from '../../../packages/domain/src/context-plan';
import { handOver, requestOrders, type DocumentReach } from './handover';
import { recordApplications } from './applications';
import { readNoteBox } from './memory';
import type { MemoryPlace } from '../../../packages/domain/src/agent-scope';
import { readOldChats } from './old-chats';
import { readLibrary } from './agent-library';
import { runAgent } from './assistant-api';
import {
  questionsForAgent,
  questionsWhileWorking,
  recordQuestions,
} from './assistant-questions';
import type { RunProgress, RunResult } from './assistant-runs';
import type { Section } from '../../../packages/domain/src/long-document';
import type { PendingWork } from '../../../packages/domain/src/pending-work';
import type { ModelChoice } from './chat-models';
import type { Meter } from './measure';
import type { PrivateVaultController } from './private-vault-controller';
import { readMail, recordMails } from './mails';
import { Unfinished, workInSteps, type LoopState } from './agent-loop';
import type { WebAccess } from './experiment-state';
import { readPages, type ReadPage } from './read-links';
import {
  searchWithExtension,
  webReaders,
  WebSearchProblem,
} from './web-search';
import type { T } from './ui';

/** The way into the web through the extensions paired with this account. */
export async function webOf(
  vault: PrivateVaultController | null,
  t: T,
): Promise<WebAccess> {
  const ids = vault ? await webReaders(vault).catch(() => []) : [];
  return {
    ids,
    search: (query, signal) => searchWithExtension(ids, query, signal),
    read: (urls, signal) => readPages(ids, urls, signal, t, true),
  };
}

/**
 * The pages and files a question links to, opened by the paired browser
 * extension. Links that cannot be read come back as notes.
 */
async function linkedPages(
  web: Promise<WebAccess>,
  urls: string[],
  signal: AbortSignal,
  t: T,
): Promise<{ pages: ReadPage[]; notes: string[] }> {
  if (!urls.length) return { pages: [], notes: [] };
  try {
    const { pages, failed } = await (await web).read(urls, signal);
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
  withoutPhotos([question, ...typedBefore.slice(-2)].join('\n'));

/** What can be fetched while memory and documents are still being read. */
export async function gatherForQuestion(options: {
  vault: PrivateVaultController | null;
  scope: AgentScope;
  chatId: string;
  question: string;
  typedBefore: string[];
  /** Places it may sort notes into. */
  places: MemoryPlace[];
  signal: AbortSignal;
  progress: RunProgress;
  t: T;
  /** Instead of the real web. */
  web?: WebAccess;
  /** Picks the notes due for a review. */
  random?: () => number;
}) {
  const { vault, question, typedBefore, signal, progress, t } = options;
  const reader = options.web ? Promise.resolve(options.web) : webOf(vault, t);
  // From now on the user can add to the question.
  progress.additions.open();
  const urls = linksInText(question);
  if (urls.length) progress.phase('reading');
  const [reading, linked, research, mail, notes, chats] = await Promise.all([
    reader,
    linkedPages(reader, urls, signal, t),
    vault ? readLibrary(vault, aboutQuestion(question, typedBefore)) : null,
    vault ? readMail(vault, options.scope) : null,
    vault
      ? readNoteBox(vault, options.scope, options.places, options.random)
      : null,
    vault ? readOldChats(vault, options.scope, options.chatId) : [],
  ]);
  return { reading, linked, research, mail, notes, chats };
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
  /** Places, plans and the day: what this chat may see. */
  context: Pick<AgentContext, 'memoryPlaces' | 'today' | 'projects'>;
  /** Its documents. */
  reach: DocumentReach;
  /** How requests are put together. */
  plan?: ContextPlan;
  /** For the subagents, if not the same. */
  helperPlan?: ContextPlan;
  /** Earlier questions of the assistant this chat may see. */
  questions: AssistantQuestion[];
  /** Projects an application can belong to. */
  projects: { id: string; name: string }[];
  /** The long document it goes on with. */
  writing?: { title: string; sections: Section[] };
  models: ModelChoice;
  /** Keeps the state of the work, to go on after an interruption. */
  keep?: (change: Partial<PendingWork>) => void;
  /** Notes what it takes. */
  meter?: Meter;
  /** Asked before each request (assistant-api.ts). */
  allow?: Parameters<typeof runAgent>[5]['allow'];
  /** Everything it had at hand when it was interrupted. */
  resume?: LoopState;
  resumed?: boolean;
  save?: (state: LoopState) => void;
  /** What the agent noted with its last answer in this chat. */
  brief?: Brief;
  gathered: Awaited<ReturnType<typeof gatherForQuestion>>;
  signal: AbortSignal;
  progress: RunProgress;
  t: T;
}): Promise<RunResult> {
  const { account, encryptionKey, vault, scope, question, typedBefore } =
    options;
  const { signal, progress, t, plan, helperPlan } = options;
  const sourceNames = options.reach.names;
  const { reading, linked, research, mail, notes, chats } = options.gathered;
  const { steps } = progress;
  const handed = handOver({
    ...{ plan, helperPlan, question, research, mail, chats, about: question },
    ...{ reach: options.reach, context: options.context },
  });
  const { sources: documents, used } = handed;
  const orders = requestOrders(plan, helperPlan);
  const desk = agentDesk({
    things: handed.things,
    brief: options.brief,
    chat: options.chatId,
  });
  if (documents.length)
    steps.add(
      'documents',
      documents.map((source) => sourceNames.get(source)).join(', '),
    );
  if (used.length) steps.add('library', used.join(', '));
  for (const { title, url } of linked.pages) steps.add('read', title || url);

  progress.phase('sending');
  /** Photos already read from this device. */
  const known = new Map<string, string | null>();
  /** The newest photos of the chat, and the texts that name them by number. */
  const look = async (added: string[]) => {
    const asked = [question, ...added].flatMap(photosIn);
    const wanted = [
      ...new Set([
        ...options.earlier.flatMap(({ question }) => photosIn(question)),
        ...asked,
      ]),
    ].slice(-PHOTOS.sent);
    for (const id of wanted)
      if (!known.has(id))
        known.set(id, await readPhoto(account, encryptionKey, id));
    const ids = wanted.filter((id) => known.get(id));
    options.models.look(ids.some((id) => asked.includes(id)));
    const named = (text: string) => namedPhotos(text, ids);
    return {
      photos: ids.map((id) => known.get(id)!),
      task: named(question),
      added: added.map(named),
      history: chatHistory(
        options.earlier.map(({ question, answer }) => ({
          question: named(question),
          answer,
        })),
        Boolean(options.brief),
        plan?.summary,
      ),
    };
  };
  const questions = vault
    ? questionsWhileWorking({
        ...{ vault, scope, chatId: options.chatId },
        known: options.questions,
        asked: progress.asked,
      })
    : null;
  const { result, web, failure, ...work } = await workInSteps({
    questions,
    plan,
    helperPlan,
    forHelper: handed.forHelper,
    extensions: reading.ids,
    search: reading.search,
    pages: linked.pages,
    typed: [...typedBefore, question].map(withoutPhotos),
    fallback: withoutPhotos(question),
    writing: options.writing,
    models: options.models,
    progress: options.keep,
    resume: options.resume,
    resumed: options.resumed,
    save: options.save,
    waiting: progress.waiting,
    helpers: progress.helpers,
    additions: progress.additions,
    asked: question,
    ended: progress.ended,
    endless: progress.endless,
    notes,
    desk,
    steps,
    signal,
    read: (urls) => reading.read(urls, signal),
    phase: (phase) => {
      progress.phase(phase);
      progress.draft(question, '');
    },
    ask: async (found, helper) => {
      if (helper) options.meter?.watch(helper.id, helper.title, helper.steps);
      const { photos, task, added, history } = await look(found.added ?? []);
      return runAgent(
        account,
        encryptionKey,
        helper?.task ?? task,
        {
          ...(helper?.context ?? {
            questions: questionsForAgent(options.questions),
            ...handed.context,
            ...(vault &&
              options.projects.length && { canApply: true as const }),
          }),
          ...found,
          ...(added.length && { added }),
          // A subagent knows only what its task says.
          ...(history.length && !helper && { history }),
        },
        helper?.signal ?? signal,
        {
          onSending: () => progress.phase('waiting'),
          onText: (answer) => {
            if (!helper) progress.draft(question, answer);
          },
          steps: helper?.steps ?? steps,
          models: helper?.models ?? options.models,
          photos,
          order: orders(helper?.id ?? ''),
          allow: options.allow,
          measure: options.meter?.of(helper?.id ?? ''),
        },
      );
    },
  }).catch((error: unknown) => {
    if (!(error instanceof Unfinished)) throw error;
    const text = whatThereIs(error, t);
    if (!text) throw error;
    const { outcome } = error;
    return {
      ...outcome,
      result: { ...outcome.result, answer: text },
      unfinished: true as const,
    };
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
    ...('unfinished' in work && { unfinished: true as const }),
    remembered: work.remembered,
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
      ...used.map((title) => `${t('externalAgent')}: ${title}`),
      // Links or the web left out: say why, next to the sources.
      ...linked.notes,
      ...(note ? [note.slice(0, 1_000)] : []),
    ].slice(0, 100),
  };
}

/** What work that broke off has found, or '' when that is nothing. */
export function whatThereIs(
  { message, outcome, reports }: Unfinished,
  t: T,
): string {
  const { result, web, links } = outcome;
  const part = (name: string, lines: string[]) =>
    lines.length ? [`**${name}**\n\n${lines.join('\n')}`] : [];
  const listed = (lines: string[] = []) =>
    lines.filter(Boolean).map((line) => `- ${line}`);
  if (
    !result.brief?.known.length &&
    !reports.length &&
    !web.length &&
    !links.length &&
    !result.document
  )
    return '';
  return [
    t('unfinished').replace('{reason}', () => message.replace(/[.\s]+$/, '')),
    // Often only what it was about to look up, but in its own words.
    ...(result.answer === '…' ? [] : [result.answer]),
    ...part(t('unfinishedKnown'), listed(result.brief?.known)),
    ...part(t('unfinishedNext'), listed(result.brief?.next)),
    ...part(
      t('unfinishedReports'),
      reports.map(({ title, text }) => `### ${title}\n\n${text}\n`),
    ),
  ]
    .join('\n\n')
    .slice(0, ANSWER_LIMIT);
}
