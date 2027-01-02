// Working sessions on a project's goal (packages/domain/src/goal-work.ts):
// gathers what the assistant knows, lets it search the web in rounds, and
// stores the result, its notebook, questions and wishes in the vault.
import { storedSteps } from '../../../packages/domain/src/agent-steps';
import { readNoteBox } from './memory';
import type { Project, Routine } from '../../../packages/domain/src/index';
import {
  GOAL,
  wishSchema,
  type GoalContext,
  type Wish,
} from '../../../packages/domain/src/goal-work';
import {
  newQuestions,
  type RoutineRun,
} from '../../../packages/domain/src/project-routines';
import {
  stepLog,
  type AgentStep,
} from '../../../packages/domain/src/agent-steps';
import type {
  LinkedPage,
  PageLink,
} from '../../../packages/domain/src/web-links';
import {
  newApplications,
  type Application,
} from '../../../packages/domain/src/applications';
import { agentScopeSchema } from '../../../packages/domain/src/agent-scope';
import { agentDesk } from './agent-desk';
import { CURRENT } from '../../../packages/domain/src/context-plan';
import { handOver, requestOrders } from './handover';
import { readMail, recordMails } from './mails';
import { workInSteps } from './agent-loop';
import { projectModels, type ModelWork } from './chat-models';
import type { Helper } from './subagents';
import { readLibrary } from './agent-library';
import { keepReport, readOldChats } from './old-chats';
import { applicationList, projectContext } from './applications';
import { runAgent } from './assistant-api';
import {
  questionsWhileWorking,
  readQuestions,
  recordQuestions,
} from './assistant-questions';
import type { PrivateVaultController } from './private-vault-controller';
import { readReminders, recordReminders } from './reminders';
import { vaultList } from './vault-list';
import {
  canReadWeb,
  webReaders,
  readLinksWithExtension,
  WebSearchProblem,
} from './web-search';

export const wishList = vaultList(
  '/api/assistant/wishes',
  'wishes',
  wishSchema,
  ({ status, decidedAt }) => (decidedAt ? { status, decidedAt } : null),
);

/**
 * Another device can search and this one cannot:
 * sessions that start by themselves are left to that device.
 */
export const worksBetterElsewhere = async (vault: PrivateVaultController) =>
  !canReadWeb() && (await webReaders(vault)).length > 0;

/** What the assistant is told about its earlier work on this project. */
export function goalContext(
  project: Project,
  routine: Routine,
  runs: RoutineRun[],
  wishes: Wish[],
): GoalContext {
  const own = runs
    .filter(({ projectId }) => projectId === project.id)
    .sort((a, b) => b.ranAt.localeCompare(a.ranAt));
  const sessions = own.filter(
    ({ routineId, goal }) => goal && routineId === routine.id,
  );
  const document = sessions.find(({ goal }) => goal?.document)?.goal?.document;
  return {
    project: project.name.slice(0, 300),
    startDate: project.dates.startDate,
    deadline: project.dates.deadline,
    // Open ones first, should there be too many.
    deliverables: [...project.deliverables]
      .sort(
        (a, b) =>
          Number(a.completedOn !== null) - Number(b.completedOn !== null),
      )
      .slice(0, 40)
      .map(({ title, due, completedOn }) => ({
        title: title.slice(0, 200),
        ...(due && { due }),
        done: completedOn !== null,
      })),
    instructions: routine.note,
    notes: sessions.some(({ goal }) => goal?.brief)
      ? ''
      : (sessions.find(({ goal }) => goal?.notes)?.goal?.notes ?? ''),
    history: sessions.slice(0, GOAL.history).map((run) => ({
      date: run.date,
      result: (run.summary ?? '').slice(0, 1_500),
      next: run.goal!.next,
      ...(run.feedback && { feedback: run.feedback }),
    })),
    ...(document && {
      document: {
        title: document.title,
        text: document.markdown.slice(0, 8_000),
      },
    }),
    checks: own
      .filter(({ goal, summary }) => !goal && summary)
      .slice(0, 5)
      .map(({ date, title, summary }) => ({
        date,
        title,
        summary: summary!.slice(0, 1_000),
      })),
    wishes: wishes
      .filter(({ projectId }) => projectId === project.id)
      .slice(0, 30)
      .map(({ title, status, reply }) => ({ title, status, reply })),
  };
}

/** The brief of the latest session of this routine that has one. */
const lastBrief = (project: Project, routine: Routine, runs: RoutineRun[]) =>
  runs
    .filter(
      ({ projectId, routineId, goal }) =>
        projectId === project.id && routineId === routine.id && goal?.brief,
    )
    .sort((a, b) => b.ranAt.localeCompare(a.ranAt))[0]?.goal?.brief;

/** Sessions at work now, by routine: they take new answers in themselves. */
const working = new Map<string, number>();
export const isWorking = (routine: string) => (working.get(routine) ?? 0) > 0;

/** One session; the caller stores the returned run. */
export async function workOnGoal(options: {
  vault: PrivateVaultController;
  project: Project;
  routine: Routine;
  today: string;
  assistant: { account: string; key: CryptoKey };
  runs: RoutineRun[];
  /** The user just answered what the last session asked. */
  continued?: boolean;
  /** Shows what is done while the session runs. */
  onSteps?: (steps: AgentStep[]) => void;
  onWork?: (work: ModelWork) => void;
  onHelpers?: (helpers: Helper[]) => void;
  signal: AbortSignal;
}): Promise<{ run: RoutineRun; save: () => Promise<void> }> {
  const { vault, project, routine, today, assistant, runs, signal } = options;
  const scope = agentScopeSchema.parse(`project:${project.id}`);
  const [wishes, allQuestions, extensions] = await Promise.all([
    wishList.read(vault),
    readQuestions(vault).catch(() => []),
    webReaders(vault).catch(() => []),
  ]);
  const earlier = allQuestions.filter((question) => question.scope === scope);
  const work = goalContext(project, routine, runs, wishes);
  const task = [
    `Work on the goal of the project "${project.name}" (reference.work).`,
    options.continued
      ? 'You asked questions in your last session; the user has now answered them (reference.questions). Go on with the answers.'
      : 'This is your next session.',
  ].join('\n');
  const about = [
    task,
    work.instructions,
    work.history[0]?.next,
    ...work.deliverables.map(({ title }) => title),
  ].join('\n');
  const brief = lastBrief(project, routine, runs);
  const [
    { context: preselected, reach },
    research,
    mail,
    reminders,
    notes,
    chats,
  ] = await Promise.all([
    projectContext(vault, assistant.account, assistant.key, project.id, about),
    readLibrary(vault, about),
    readMail(vault, scope),
    readReminders(vault, scope),
    readNoteBox(vault, scope),
    readOldChats(vault, scope, routine.id),
  ]);
  const models = await projectModels(
    { ...assistant, vault, onWork: options.onWork },
    project.id,
  );
  signal.throwIfAborted();
  const steps = stepLog(options.onSteps);
  const handed = handOver({
    ...{ plan: CURRENT, reach, about, research, mail, chats },
    ...{ question: about, context: { today } },
  });
  const orders = requestOrders(CURRENT);
  const desk = agentDesk({
    things: handed.things,
    brief,
  });
  if (handed.used.length) steps.add('library', handed.used.join(', '));

  const available = canReadWeb() ? extensions : [];
  const read = async (urls: string[]) => {
    const pages: (LinkedPage & { links?: PageLink[] })[] = [];
    const failed: { url: string; reason: string }[] = [];
    for (const page of await readLinksWithExtension(
      available,
      urls,
      signal,
      true,
    ))
      if ('text' in page) pages.push(page);
      else
        failed.push({
          url: page.url,
          reason: 'error' in page ? page.error : 'a file, not a page',
        });
    return { pages, failed };
  };
  const { pages: linked } = routine.urls.length
    ? await read(routine.urls).catch((error: unknown) => {
        signal.throwIfAborted();
        if (!(error instanceof WebSearchProblem)) throw error;
        work.problem = 'The websites of this task could not be read.';
        return { pages: [] };
      })
    : { pages: [] };
  for (const { title, url } of linked) steps.add('read', title || url);

  // What the user wrote; nothing else reaches the search engine.
  const typed = [
    project.name,
    ...project.deliverables.map(({ title }) => title),
    routine.title,
    routine.note,
    ...earlier.map(({ answer }) => answer ?? ''),
    ...work.history.map(({ feedback }) => feedback?.text ?? ''),
  ];
  const asking = questionsWhileWorking({
    ...{ vault, scope, chatId: routine.id },
    known: earlier,
  });
  working.set(routine.id, (working.get(routine.id) ?? 0) + 1);
  const { result, web, links } = await workInSteps({
    questions: asking,
    plan: CURRENT,
    forHelper: handed.forHelper,
    reported: keepReport(vault, { scope, chatId: routine.id }),
    extensions: available,
    pages: linked,
    typed,
    notes,
    fallback: project.name,
    desk,
    steps,
    signal,
    read,
    models,
    helpers: options.onHelpers,
    ask: (found, helper) =>
      runAgent(
        assistant.account,
        assistant.key,
        helper?.task ?? task.slice(0, 4_000),
        {
          ...(helper?.context ?? {
            questions: preselected.questions,
            ...handed.context,
            ...(reminders && { reminders }),
          }),
          ...found,
          // A subagent knows only what its task says.
          ...(!helper && { work }),
        },
        helper?.signal ?? signal,
        {
          // Streamed, so that a long answer does not run into the time limit.
          onText: () => {},
          steps: helper?.steps ?? steps,
          models: helper?.models ?? models,
          order: orders(helper?.id ?? ''),
          measure: helper?.measure,
        },
      ),
  }).finally(() => {
    working.set(routine.id, working.get(routine.id)! - 1);
  });
  const pageLinks = links.flatMap((page) => page.links ?? []);

  const now = new Date().toISOString();
  const sources = [...links, ...web].map(({ title, url }) => ({ title, url }));
  const run: RoutineRun = {
    id: crypto.randomUUID(),
    projectId: project.id,
    routineId: routine.id,
    date: today,
    project: project.name.slice(0, 300),
    title: routine.title.slice(0, 300),
    note: routine.note.slice(0, 1_000),
    pages: [],
    summary: result.answer.slice(0, 8_000),
    ranAt: now,
    readAt: null,
    goal: {
      // Without a usable brief the last one, or the old notebook, stays.
      notes: result.brief || brief ? '' : work.notes,
      next: result.brief?.next[0]?.slice(0, GOAL.next) ?? '',
      ...((result.brief ?? brief) && { brief: result.brief ?? brief }),
      sources: sources.slice(0, 20),
      ...(result.document && { document: result.document }),
      ...(steps.list().length && { steps: storedSteps(steps.list()) }),
    },
  };
  return {
    run,
    save: async () => {
      if (result.applications.length)
        await applicationList.save(
          vault,
          newApplications(
            result.applications,
            [
              ...pageLinks,
              ...sources.map(({ title, url }) => ({ text: title, url })),
            ],
            await applicationList.read(vault),
          ).map((offer): Application => ({
            id: crypto.randomUUID(),
            projectId: project.id,
            project: run.project,
            ...offer,
            status: 'found',
            foundAt: now,
            decidedAt: null,
          })),
        );
      await recordMails(
        vault,
        result.emails,
        { scope, chatId: routine.id, place: project.name },
        { typed, pages: [...links, ...web] },
      );
      await recordReminders(
        vault,
        result.reminders,
        { scope, chatId: routine.id },
        today,
      );
      const open = earlier.filter(({ answer }) => answer === null).length;
      await recordQuestions(
        vault,
        scope,
        routine.id,
        newQuestions(result.questions, [
          ...earlier.map(({ question }) => question),
          ...asking.mine().map(({ text }) => text),
        ]).slice(
          0,
          Math.min(
            GOAL.questions,
            Math.max(0, GOAL.openQuestions - open - asking.mine().length),
          ),
        ),
      );
      const titles = newQuestions(
        result.wishes.map(({ title }) => title),
        wishes.map(({ title }) => title),
      );
      await wishList.save(
        vault,
        result.wishes
          .filter(({ title }) => titles.includes(title))
          .slice(0, GOAL.wishes)
          .map((wish) => ({
            id: crypto.randomUUID(),
            projectId: project.id,
            project: run.project,
            ...wish,
            status: 'open' as const,
            reply: '',
            askedAt: now,
            decidedAt: null,
          })),
      );
    },
  };
}
