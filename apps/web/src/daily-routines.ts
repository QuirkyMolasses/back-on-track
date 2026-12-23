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
import { vaultList } from './vault-list';
import { runAgent } from './assistant-api';
import type { PrivateVaultController } from './private-vault-controller';
import {
  pairedExtensionIds,
  readLinksWithExtension,
  WebSearchProblem,
} from './web-search';

const runList = vaultList(
  '/api/routines/runs',
  'runs',
  routineRunSchema,
  ({ readAt }) => (readAt ? { readAt } : null),
);
export const readRoutineRuns = runList.read;
/** All stored results, kept current when tasks run or are read. */
export const useRoutineRuns = runList.useList;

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

export type RoutineMessages = {
  noExtension: string;
  noPermission: string;
  failed: string;
  fileSkipped: string;
};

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
  signal: AbortSignal;
}): Promise<{ run: RoutineRun; news: boolean }> {
  const { vault, project, routine, today, assistant, messages, signal } =
    options;
  const pages: RoutineRunPage[] = [];
  const links = new Map<string, PageLink[]>();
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
      const extensions = await pairedExtensionIds(vault);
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
  const fresh = pages.filter((page) => page.newText);
  if (assistant && fresh.length)
    try {
      const result = await runAgent(
        assistant.account,
        assistant.key,
        routineSummaryTask(project, routine),
        {
          global: { documents: '', memory: [] },
          project: { documents: '', memory: [] },
          links: fresh.map((page) => ({
            title: page.title,
            url: page.url,
            text: linesWithLinks(page.newText, links.get(page.url) ?? []).slice(
              0,
              WEB_LINKS.pageChars,
            ),
          })),
          today,
        },
        signal,
      );
      summary = result.answer.slice(0, 8_000);
      nothingNew = result.nothingNew;
      if (result.applications.length)
        offers = newApplications(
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
  // Saved after the result: an interrupted run shows its news again rather
  // than losing them.
  if (snapshots.length)
    await vault.api('/api/routines/pages', 'PUT', snapshots);
  return {
    run,
    news:
      offers.length > 0 ||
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
      ]),
    ]),
  );
  useEffect(() => {
    if (!vault || !projects.some((project) => project.routines?.length)) return;
    const controller = new AbortController();
    const run = async () => {
      const due = routinesDue(projects, await readRoutineRuns(vault), today);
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
