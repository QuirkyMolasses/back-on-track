// Runs projects' daily tasks in this browser: the paired extension reads the
// pages, the text is compared with the last check, and the assistant (when it
// is unlocked) summarizes what is new. Results go to the encrypted vault and
// appear on the overview.
import { useEffect } from 'react';
import { z } from 'zod';
import type { Project, Routine } from '../../../packages/domain/src/index';
import {
  linesWithLinks,
  newPageText,
  newQuestions,
  quietRun,
  ROUTINE_RUNS,
  routinePageId,
  routinePageSchema,
  routineRunSchema,
  routinesDue,
  routineSummaryTask,
  type RoutineRun,
  type RoutineRunPage,
} from '../../../packages/domain/src/project-routines';
import {
  WEB_LINKS,
  type PageLink,
} from '../../../packages/domain/src/web-links';
import {
  newApplications,
  type Application,
} from '../../../packages/domain/src/applications';
import { applicationList } from './applications';
import {
  questionsForAgent,
  readQuestions,
  recordQuestions,
} from './assistant-questions';
import { vaultList } from './vault-list';
import { workOnGoal, worksBetterElsewhere } from './goal-work';
import { runAgent } from './assistant-api';
import type { AgentStep } from '../../../packages/domain/src/agent-steps';
import { projectModels, type ModelWork } from './chat-models';
import type { Helper } from './subagents';
import type { PrivateVaultController } from './private-vault-controller';
import type { T } from './ui';
import {
  webReaders,
  readLinksWithExtension,
  WebSearchProblem,
} from './web-search';

export const runList = vaultList(
  '/api/routines/runs',
  'runs',
  routineRunSchema,
  ({ readAt }) => (readAt ? { readAt } : null),
);
export const readRoutineRuns = runList.read;
/** All stored results, kept current when tasks run or are read. */
export const useRoutineRuns = runList.useList;

/** The user's word on a session; the assistant follows it in the next one. */
export const giveFeedback = (
  vault: PrivateVaultController,
  run: RoutineRun,
  feedback: NonNullable<RoutineRun['feedback']>,
) =>
  runList.save(vault, [{ ...run, feedback, readAt: new Date().toISOString() }]);

/** Marks results as read (or a reminder as done). */
export function markRoutineRunsRead(
  vault: PrivateVaultController,
  runs: RoutineRun[],
) {
  const readAt = new Date().toISOString();
  return runList.save(
    vault,
    runs.map((run) => ({ ...run, readAt })),
  );
}

/** "every 4 days · 2 websites", "every day · reminder" */
export const routineRhythm = (
  { urls, everyDays = 1, agent }: Pick<Routine, 'urls' | 'everyDays' | 'agent'>,
  t: T,
) =>
  `${
    everyDays > 1
      ? t('routineEvery').replace('{days}', String(everyDays))
      : t('routineEveryDay')
  } · ${
    agent
      ? t('routineAgent')
      : urls.length
        ? t('routineSites').replace('{count}', String(urls.length))
        : t('routineReminder')
  }`;

export type RoutineMessages = {
  noExtension: string;
  noPermission: string;
  failed: string;
  fileSkipped: string;
  locked: string;
};
export const routineMessages = (t: T): RoutineMessages => ({
  noExtension: t('routineNoExtension'),
  noPermission: t('routineNoPermission'),
  failed: t('routineFailed'),
  fileSkipped: t('routineFileSkipped'),
  locked: t('applicationLocked'),
});

type RoutineLinks = Map<string, PageLink[]>;
/** Questions of a daily task belong to its project; it takes a chat's place. */
const questionScope = (project: Project) => `project:${project.id}`;

/** Lets the assistant read the new lines; offers and questions are its own. */
async function askAssistant(options: {
  vault: PrivateVaultController;
  project: Project;
  routine: Routine;
  today: string;
  assistant: { account: string; key: CryptoKey };
  fresh: RoutineRunPage[];
  links: RoutineLinks;
  continued?: boolean;
  signal: AbortSignal;
}) {
  const { vault, project, routine, assistant, links, signal } = options;
  const earlier = (await readQuestions(vault).catch(() => [])).filter(
    ({ scope }) => scope === questionScope(project),
  );
  const models = await projectModels({ ...assistant, vault }, project.id);
  const result = await runAgent(
    assistant.account,
    assistant.key,
    routineSummaryTask(project, routine, options.continued),
    {
      global: { documents: '' },
      project: { documents: '' },
      links: options.fresh.map((page) => ({
        title: page.title,
        url: page.url,
        text: linesWithLinks(page.newText, links.get(page.url) ?? []).slice(
          0,
          WEB_LINKS.pageChars,
        ),
      })),
      today: options.today,
      ...(earlier.length && { questions: questionsForAgent(earlier) }),
    },
    signal,
    { models },
  );
  const offers: Application[] = result.applications.length
    ? newApplications(
        result.applications,
        [...links.values()].flat(),
        await applicationList.read(vault),
      ).map((offer) => ({
        id: crypto.randomUUID(),
        projectId: project.id,
        project: project.name.slice(0, 300),
        ...offer,
        status: 'found' as const,
        foundAt: new Date().toISOString(),
        decidedAt: null,
      }))
    : [];
  return {
    summary: result.answer.slice(0, 8_000),
    nothingNew: result.nothingNew,
    offers,
    questions: newQuestions(
      result.questions,
      earlier.map(({ question }) => question),
    ),
  };
}

/**
 * The user answered what a daily task asked: it goes on with today's (or its
 * last) new lines. The result replaces the earlier one on the overview.
 */
export async function continueRoutine(options: {
  vault: PrivateVaultController;
  project: Project;
  routine: Routine;
  today: string;
  assistant: { account: string; key: CryptoKey };
  signal: AbortSignal;
}) {
  const { vault, project, routine, today, assistant, signal } = options;
  if (routine.agent) {
    const runs = await readRoutineRuns(vault);
    const { run, save } = await workOnGoal({
      ...{ vault, project, routine, today, assistant, runs, signal },
      continued: true,
    });
    // The new result replaces the one that asked.
    const replaced = runs.filter(
      ({ routineId, readAt }) => routineId === routine.id && !readAt,
    );
    await runList.save(vault, [
      ...replaced.map((old) => ({ ...old, readAt: run.ranAt })),
      run,
    ]);
    await save();
    return;
  }
  const last = (await readRoutineRuns(vault))
    .filter(({ routineId }) => routineId === routine.id)
    .filter(({ pages }) => pages.some(({ newText }) => newText))
    .sort((a, b) => b.ranAt.localeCompare(a.ranAt))[0];
  if (!last) return;
  const fresh = last.pages.filter((page) => page.newText);
  // Offers need the items' own links. Where no extension can read the pages
  // again (on a phone), the result is a summary without offers.
  const links: RoutineLinks = new Map();
  try {
    for (const page of await readLinksWithExtension(
      await webReaders(vault),
      fresh.map(({ url }) => url),
      signal,
      true,
    ))
      if ('text' in page) links.set(page.url, page.links ?? []);
  } catch {
    signal.throwIfAborted();
  }
  const result = await askAssistant({
    vault,
    project,
    routine,
    today,
    assistant,
    fresh,
    links,
    signal,
    continued: true,
  });
  await applicationList.save(vault, result.offers);
  const ranAt = new Date().toISOString();
  await runList.save(vault, [
    ...(last.readAt ? [] : [{ ...last, readAt: ranAt }]),
    {
      ...last,
      id: crypto.randomUUID(),
      summary: result.summary,
      ranAt,
      readAt: null,
    },
  ]);
  await recordQuestions(
    vault,
    questionScope(project),
    routine.id,
    result.questions,
  );
}

/**
 * Runs one daily task now and stores its result. `news` tells whether there
 * is something for the user on the overview.
 */
export async function runRoutine(options: {
  vault: PrivateVaultController;
  project: Project;
  routine: Routine;
  today: string;
  /** The assistant, when unlocked: account and its key. */
  assistant: { account: string; key: CryptoKey } | null;
  messages: RoutineMessages;
  /** Shows what a session on the goal does while it runs. */
  onSteps?: (steps: AgentStep[]) => void;
  onWork?: (work: ModelWork) => void;
  onHelpers?: (helpers: Helper[]) => void;
  signal: AbortSignal;
}): Promise<{ run: RoutineRun; news: boolean }> {
  const { vault, project, routine, today, assistant, messages, signal } =
    options;
  if (routine.agent) {
    if (!assistant) throw new Error(messages.locked);
    const runs = await readRoutineRuns(vault);
    const { run, save } = await workOnGoal({
      ...{ vault, project, routine, today, assistant, runs, signal },
      onSteps: options.onSteps,
      onWork: options.onWork,
      onHelpers: options.onHelpers,
    });
    await runList.save(vault, [run]);
    await save();
    return { run, news: true };
  }
  const pages: RoutineRunPage[] = [];
  const links: RoutineLinks = new Map();
  const snapshots: { id: string; text: string; checkedAt: string }[] = [];
  if (routine.urls.length) {
    const stored = new Map(
      z
        .object({ pages: z.array(routinePageSchema) })
        .parse(await vault.api('/api/routines/pages', 'GET'))
        .pages.map((page) => [page.id, page.text]),
    );
    let results: Awaited<ReturnType<typeof readLinksWithExtension>> = [];
    let problem = '';
    try {
      const extensions = await webReaders(vault);
      results = await readLinksWithExtension(
        extensions,
        routine.urls,
        signal,
        true,
      ).catch((error: unknown) => {
        // Extensions before 1.18 do not know about links.
        if (
          !(error instanceof WebSearchProblem) ||
          error.reason !== 'extension'
        )
          throw error;
        return readLinksWithExtension(extensions, routine.urls, signal);
      });
    } catch (error) {
      if (!(error instanceof WebSearchProblem)) throw error;
      problem = (
        error.reason === 'extension'
          ? messages.noExtension
          : error.reason === 'permission'
            ? messages.noPermission
            : messages.failed
      ).slice(0, 300);
    }
    for (const url of routine.urls) {
      const result = results.find((item) => item.url === url);
      if (!result || 'error' in result || !('text' in result)) {
        pages.push({
          url,
          title: url.slice(0, 300),
          newText: '',
          first: false,
          error: (
            problem ||
            (result && 'error' in result
              ? result.error
              : result
                ? messages.fileSkipped
                : messages.failed)
          ).slice(0, 300),
        });
        continue;
      }
      links.set(url, result.links ?? []);
      const id = routinePageId(routine.id, url);
      const text = result.text.slice(0, ROUTINE_RUNS.pageChars);
      pages.push({
        url,
        title: result.title.slice(0, 300),
        ...newPageText(stored.get(id), text),
      });
      snapshots.push({ id, text, checkedAt: new Date().toISOString() });
    }
  }
  let summary: string | null = null;
  let nothingNew = false;
  let offers: Application[] = [];
  let questions: string[] = [];
  const fresh = pages.filter((page) => page.newText);
  if (assistant && fresh.length)
    try {
      ({ summary, nothingNew, offers, questions } = await askAssistant({
        vault,
        project,
        routine,
        today,
        assistant,
        fresh,
        links,
        signal,
      }));
    } catch {
      // Without a summary the new lines are still shown.
      signal.throwIfAborted();
    }
  const run: RoutineRun = {
    id: crypto.randomUUID(),
    projectId: project.id,
    routineId: routine.id,
    date: today,
    project: project.name.slice(0, 300),
    title: routine.title.slice(0, 300),
    note: routine.note.slice(0, 1_000),
    pages,
    summary,
    ranAt: new Date().toISOString(),
    readAt: null,
  };
  // A check that found nothing is stored as read: nothing to show or notify.
  const quiet =
    quietRun(run) || (nothingNew && !pages.some((page) => page.error));
  if (quiet) run.readAt = run.ranAt;
  await applicationList.save(vault, offers);
  await runList.save(vault, [run]);
  await recordQuestions(vault, questionScope(project), routine.id, questions);
  // Saved after the result: an interrupted run shows its news again rather
  // than losing them.
  if (snapshots.length)
    await vault.api('/api/routines/pages', 'PUT', snapshots);
  return {
    run,
    news:
      offers.length > 0 ||
      questions.length > 0 ||
      (!quiet && pages.some((page) => page.newText && !page.first)),
  };
}

/**
 * Runs the day's due tasks once, in one tab of this browser, the first time
 * the app is open that day. A notification says when something new arrived.
 */
export function useDailyRoutines(options: {
  vault: PrivateVaultController | null;
  projects: Project[];
  today: string;
  assistant: { account: string; key: CryptoKey } | null;
  messages: RoutineMessages;
  notify: (count: number) => string;
}) {
  const { vault, projects, today, assistant, messages, notify } = options;
  // Re-run only when the set of tasks or the day changes.
  const signature = JSON.stringify(
    projects.map((project) => [
      project.id,
      project.dates,
      project.routines?.map((routine) => [
        routine.id,
        routine.active,
        routine.urls,
        routine.everyDays,
        routine.agent,
      ]),
    ]),
  );
  useEffect(() => {
    if (!vault || !projects.some((project) => project.routines?.length)) return;
    const controller = new AbortController();
    const run = async () => {
      const all = routinesDue(projects, await readRoutineRuns(vault), today);
      // The assistant's own work needs it unlocked, and the web if possible.
      const working =
        assistant !== null &&
        all.some(({ routine }) => routine.agent) &&
        !(await worksBetterElsewhere(vault));
      const due = all.filter(({ routine }) => !routine.agent || working);
      let news = 0;
      for (const { project, routine } of due) {
        if (controller.signal.aborted) return;
        try {
          const result = await runRoutine({
            vault,
            project,
            routine,
            today,
            assistant,
            messages,
            signal: controller.signal,
          });
          if (result.news) news++;
        } catch {
          // One failing task does not stop the others; it runs again later.
        }
      }
      if (
        news &&
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted'
      )
        void navigator.serviceWorker
          ?.getRegistration()
          .then((registration) =>
            registration?.showNotification('Back on Track', {
              body: notify(news),
              tag: `routines:${today}`,
              data: { url: '/#overview' },
              icon: '/icons/icon-192.png',
            }),
          )
          .catch(() => {});
    };
    const locks = navigator.locks;
    if (locks)
      void locks
        .request(
          `back-on-track:routines:${vault.account}`,
          // A second tab waits, then finds today's results and does nothing.
          { signal: controller.signal },
          run,
        )
        .catch(() => {});
    else void run().catch(() => {});
    return () => controller.abort();
  }, [vault, today, signature, Boolean(assistant)]); // eslint-disable-line react-hooks/exhaustive-deps
}
