// Runs projects' daily tasks in this browser: the paired extension reads the
// pages, the text is compared with the last check, and the assistant (when it
// is unlocked) summarizes what is new. Results go to the encrypted vault and
// appear on the overview.
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { Project, Routine } from '../../../packages/domain/src/index';
import {
  newPageText,
  ROUTINE_RUNS,
  routinePageId,
  routinePageSchema,
  routineRunSchema,
  routinesDue,
  routineSummaryTask,
  type RoutineRun,
  type RoutineRunPage,
} from '../../../packages/domain/src/project-routines';
import { WEB_LINKS } from '../../../packages/domain/src/web-links';
import { runAgent } from './assistant-api';
import type { PrivateVaultController } from './private-vault-controller';
import { readLinksWithExtension, WebSearchProblem } from './web-search';

const ROUTINES_CHANGED = 'back-on-track:routines-changed';
const changed = () => window.dispatchEvent(new Event(ROUTINES_CHANGED));

export async function readRoutineRuns(vault: PrivateVaultController) {
  return z
    .object({ runs: z.array(routineRunSchema) })
    .parse(await vault.api('/api/routines/runs', 'GET')).runs;
}

/** Marks results as read (or a reminder as done). */
export async function markRoutineRunsRead(
  vault: PrivateVaultController,
  runs: RoutineRun[],
) {
  if (!runs.length) return;
  const readAt = new Date().toISOString();
  await vault.api(
    '/api/routines/runs',
    'PUT',
    runs.map((run) => ({ ...run, readAt })),
  );
  changed();
}

/** All stored results, kept current when tasks run or are read. */
export function useRoutineRuns(vault: PrivateVaultController | null) {
  const [runs, setRuns] = useState<RoutineRun[]>([]);
  useEffect(() => {
    if (!vault) return;
    let alive = true;
    let synced = false;
    // This device's copy at once, then the synced one.
    vault
      .peek('/api/routines/runs')
      .then((raw) => {
        if (alive && !synced)
          setRuns(
            z.object({ runs: z.array(routineRunSchema) }).parse(raw).runs,
          );
      })
      .catch(() => {});
    const load = () =>
      void readRoutineRuns(vault)
        .then((list) => {
          synced = true;
          if (alive) setRuns(list);
        })
        .catch(() => {});
    load();
    window.addEventListener(ROUTINES_CHANGED, load);
    return () => {
      alive = false;
      window.removeEventListener(ROUTINES_CHANGED, load);
    };
  }, [vault]);
  return runs;
}

/** Extensions paired with this account (revoked ones left out). */
export async function pairedExtensionIds(vault: PrivateVaultController) {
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
    .safeParse(await vault.api('/api/integration', 'GET'));
  return integration.success
    ? integration.data.connections.flatMap((row) =>
        row.extension_id && !row.revoked ? [row.extension_id] : [],
      )
    : [];
}

export type RoutineMessages = {
  noExtension: string;
  noPermission: string;
  failed: string;
  fileSkipped: string;
};

/** Runs one daily task now and stores its result. */
export async function runRoutine(options: {
  vault: PrivateVaultController;
  project: Project;
  routine: Routine;
  today: string;
  /** The assistant, when unlocked: account and its key. */
  assistant: { account: string; key: CryptoKey } | null;
  messages: RoutineMessages;
  signal: AbortSignal;
}): Promise<RoutineRun> {
  const { vault, project, routine, today, assistant, messages, signal } =
    options;
  const pages: RoutineRunPage[] = [];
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
      results = await readLinksWithExtension(
        await pairedExtensionIds(vault),
        routine.urls,
        signal,
      );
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
  const fresh = pages.filter((page) => page.newText);
  if (assistant && fresh.length)
    try {
      summary = (
        await runAgent(
          assistant.account,
          assistant.key,
          routineSummaryTask(project, routine),
          {
            global: { documents: '', memory: [] },
            project: { documents: '', memory: [] },
            links: fresh.map((page) => ({
              title: page.title,
              url: page.url,
              text: page.newText.slice(0, WEB_LINKS.pageChars),
            })),
            today,
          },
          signal,
        )
      ).answer.slice(0, 8_000);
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
  await vault.api('/api/routines/runs', 'PUT', [run]);
  // Saved after the result: an interrupted run shows its news again rather
  // than losing them.
  if (snapshots.length)
    await vault.api('/api/routines/pages', 'PUT', snapshots);
  changed();
  return run;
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
          if (result.pages.some((page) => page.newText && !page.first)) news++;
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
