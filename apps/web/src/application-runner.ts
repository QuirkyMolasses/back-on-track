// Prepares applications the user said yes to, one after the other; it goes on
// while the user is elsewhere in the app. Nothing starts without that yes, and
// sending needs another one.
import { useSyncExternalStore } from 'react';
import type { Application } from '../../../packages/domain/src/applications';
import {
  applicationList,
  draftList,
  prepareApplication,
  type PreparePhase,
} from './applications';
import { CanvaProblem, designList } from './canva';
import type { PrivateVaultController } from './private-vault-controller';
import { errorText, fill, type T } from './ui';
import { WebSearchProblem } from './web-search';

export type Preparing =
  { phase: 'queued' | PreparePhase } | { phase: 'failed'; error: string };

let work: Record<string, Preparing> = {};
const listeners = new Set<() => void>();
const show = (id: string, next: Preparing | null) => {
  work = { ...work };
  if (next) work[id] = next;
  else delete work[id];
  listeners.forEach((listener) => listener());
};
/** What is being prepared, by application. */
export const usePreparing = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => work,
  );

let serial: Promise<unknown> = Promise.resolve();

export function applicationProblem(failure: unknown, t: T) {
  if (!(failure instanceof WebSearchProblem)) return errorText(failure);
  return (
    t(
      failure.reason === 'extension'
        ? 'applicationNoExtension'
        : failure.reason === 'permission'
          ? 'routineNoPermission'
          : 'applicationFailed',
    ) + (failure.detail ? ` (${failure.detail})` : '')
  );
}

const CANVA_PROBLEMS = {
  missing: 'canvaMissing',
  expired: 'canvaExpired',
  refused: 'canvaRefused',
  closed: 'canvaClosed',
} as const;
export const canvaProblem = (failure: unknown, t: T) =>
  failure instanceof CanvaProblem
    ? t(CANVA_PROBLEMS[failure.reason])
    : errorText(failure);

/** Only ever called by the user's click. */
export function prepare(options: {
  vault: PrivateVaultController;
  key: CryptoKey;
  application: Application;
  today: string;
  t: T;
}) {
  const { vault, key, application, today, t } = options;
  const { id } = application;
  const current = work[id];
  if (current && current.phase !== 'failed') return;
  show(id, { phase: 'queued' });
  const job = async () => {
    const [stored, drafts] = await Promise.all([
      applicationList.read(vault),
      draftList.read(vault),
    ]);
    const now = stored.find((item) => item.id === id) ?? application;
    const before = drafts.find((draft) => draft.id === id);
    // Refused or sent meanwhile, here or in another tab.
    if (before?.submitted || !['found', 'filled'].includes(now.status)) return;
    const { draft, designs } = await prepareApplication({
      ...{ vault, key, today },
      application: now,
      ...(before && { tabId: before.tabId }),
      names: {
        cv: `${t('applicationCvName')} ${now.organization || now.title}`,
        letter: `${t('applicationLetterName')} ${now.organization || now.title}`,
      },
      notices: {
        filled: t('applicationNotice'),
        noForm: t('applicationNoFormNotice'),
        unfit: t('canvaUnfit'),
      },
      designProblem: (name, failure) =>
        `${fill(t('canvaNotUsed'), { name })} ${canvaProblem(failure, t)}`,
      onPhase: (phase) => show(id, { phase }),
    });
    await designList.save(vault, designs);
    await draftList.save(vault, [draft]);
    if (draft.found && now.status === 'found')
      await applicationList.save(vault, [
        { ...now, status: 'filled', decidedAt: new Date().toISOString() },
      ]);
    void announce(t('applicationReadyNotice'));
  };
  const locked = async () => {
    await (navigator.locks
      ? navigator.locks.request(
          `back-on-track:applications:${vault.account}`,
          job,
        )
      : job());
  };
  serial = serial.then(locked).then(
    () => show(id, null),
    (failure: unknown) =>
      show(id, { phase: 'failed', error: applicationProblem(failure, t) }),
  );
}

async function announce(body: string) {
  if (
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted'
  )
    return;
  const registration = await navigator.serviceWorker
    ?.getRegistration()
    .catch(() => undefined);
  await registration
    ?.showNotification('Back on Track', {
      body,
      tag: 'application-ready',
      data: { url: '/#overview' },
      icon: '/icons/icon-192.png',
    })
    .catch(() => {});
}
