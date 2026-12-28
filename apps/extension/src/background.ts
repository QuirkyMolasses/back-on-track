import {
  CACHE_LOCK_ALARM,
  expirePrivateStorage,
  importerStorage,
  revokePrivateStorage,
  revokePrivateTab,
} from './private-storage';
import {
  privateExtensionGrantSchema,
  privateExtensionLockSchema,
} from '../../../packages/domain/src/private-vault';
import { acceptPrivateConfiguration } from './private-sync';
import { relayAiRequests } from './ai-relay';
import { answerWebSearch } from './web-search';
import { requireIlias } from './features';
import { AppAccessMissing, pairWithToken } from './pairing';
import { extensionPairRequestSchema } from '../../../packages/domain/src/extension-pairing';
import { webSearchRequestSchema } from '../../../packages/domain/src/web-search';
import { readLinksRequestSchema } from '../../../packages/domain/src/web-links';
import { answerReadLinks } from './web-links';
import { applicationRequestSchema } from '../../../packages/domain/src/applications';
import { answerApplication } from './application-form';
import {
  importSchema,
  syncRequestSchema,
  extensionCommandSchema,
} from '../../../packages/domain/src/index';
import {
  runSync,
  connectionConfig,
  syncState,
  resetLocalRetryPause,
  enableDailySync,
  disableDailySync,
  runFileCheck,
  liveFileDetails,
} from './sync';
import { popupSyncRequestSchema, popupControlRequestSchema } from './messages';
import {
  localAIControlSchema,
  localAIProgressSchema,
} from './local-ai-protocol';
import {
  localAIState,
  configureLocalAI,
  probeLocalAI,
  resetLocalAIRetry,
  localAIProgress,
} from './local-ai';
declare const __APP_ORIGIN__: string;
relayAiRequests();
chrome.tabs?.onRemoved?.addListener((tab) => {
  void revokePrivateTab(tab).catch(() => {});
});
chrome.alarms?.onAlarm?.addListener(({ name }) => {
  if (name === CACHE_LOCK_ALARM) void expirePrivateStorage().catch(() => {});
});
// Run long imports in the service worker so closing the popup does not cancel them.
chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  const progress = localAIProgressSchema.safeParse(message);
  if (
    progress.success &&
    sender.id === chrome.runtime.id &&
    sender.url === chrome.runtime.getURL('local-ai-offscreen.html') &&
    !sender.tab
  ) {
    void localAIProgress(
      progress.data.nonce,
      progress.data.phase,
      progress.data.progress,
    )
      .then(() => respond({ ok: true }))
      .catch(() => respond({ ok: false }));
    return true;
  }
  if (
    sender.id !== chrome.runtime.id ||
    sender.url !== chrome.runtime.getURL('popup.html')
  )
    return false;
  const ai = localAIControlSchema.safeParse(message);
  if (ai.success) {
    void (async () => {
      let message: string | undefined;
      if (ai.data.action === 'configure')
        await configureLocalAI(ai.data.settings!);
      if (ai.data.action === 'probe') message = await probeLocalAI();
      if (ai.data.action === 'retry') {
        await requireIlias();
        await resetLocalAIRetry();
        void runSync('dashboard').catch(() => {});
      }
      return { ...(await localAIState()), ...(message ? { message } : {}) };
    })()
      .then((state) => respond({ nonce: ai.data.nonce, ok: true, ...state }))
      .catch(() =>
        respond({
          nonce: ai.data.nonce,
          ok: false,
          error:
            'Lokale KI konnte nicht eingerichtet werden. Modellwahl und WebGPU prüfen.',
        }),
      );
    return true;
  }
  const control = popupControlRequestSchema.safeParse(message);
  if (control.success) {
    void (async () => {
      if (
        control.data.action === 'enable-daily' ||
        control.data.action === 'check-files'
      )
        await requireIlias();
      if (control.data.action === 'reset-pause') await resetLocalRetryPause();
      if (control.data.action === 'enable-daily') await enableDailySync();
      if (control.data.action === 'disable-daily') await disableDailySync();
      if (control.data.action === 'check-files') await runFileCheck();
      return syncState();
    })()
      .then((state) =>
        respond({ version: 2, nonce: control.data.nonce, ok: true, ...state }),
      )
      .catch((e: unknown) =>
        respond({
          version: 2,
          nonce: control.data.nonce,
          ok: false,
          error: e instanceof Error ? e.message : 'Erweiterung erneut öffnen.',
        }),
      );
    return true;
  }
  const parsed = popupSyncRequestSchema.safeParse(message);
  if (!parsed.success) return false;
  const { mode, tabId, nonce } = parsed.data;
  void requireIlias()
    .then(() => runSync(mode, false, tabId))
    .then(() => respond({ version: 2, nonce, ok: true }))
    .catch((e: unknown) =>
      respond({
        version: 2,
        nonce,
        ok: false,
        error: e instanceof Error ? e.message : 'Import fehlgeschlagen',
      }),
    );
  return true;
});
// No content-script bridge, no window.postMessage, and no authentication data.
chrome.runtime.onMessageExternal.addListener(
  (message: unknown, sender, respond) => {
    if (
      sender.origin !== __APP_ORIGIN__ ||
      !sender.url ||
      new URL(sender.url).origin !== __APP_ORIGIN__
    )
      return false;
    const pair = extensionPairRequestSchema.safeParse(message);
    if (pair.success) {
      const reply = { version: 1, nonce: pair.data.nonce };
      void pairWithToken(pair.data.token).then(
        () => respond({ ...reply, ok: true }),
        (error: unknown) =>
          respond({
            ...reply,
            ok: false,
            error:
              error instanceof AppAccessMissing ? 'permission' : 'rejected',
          }),
      );
      return true;
    }
    const search = webSearchRequestSchema.safeParse(message);
    if (search.success) {
      void answerWebSearch(search.data).then(respond);
      return true;
    }
    const links = readLinksRequestSchema.safeParse(message);
    if (links.success) {
      void answerReadLinks(links.data).then(respond);
      return true;
    }
    const application = applicationRequestSchema.safeParse(message);
    if (application.success) {
      void answerApplication(application.data).then(respond);
      return true;
    }
    const lock = privateExtensionLockSchema.safeParse(message);
    if (lock.success) {
      void revokePrivateStorage(lock.data.accountId, lock.data.session).then(
        () => respond({ ok: true }),
        () => respond({ ok: false }),
      );
      return true;
    }
    const privateConfig = privateExtensionGrantSchema.safeParse(message);
    if (privateConfig.success) {
      void acceptPrivateConfiguration(privateConfig.data, sender.tab?.id)
        .then(() =>
          respond({ version: 1, nonce: privateConfig.data.nonce, ok: true }),
        )
        .catch((e: unknown) =>
          respond({
            version: 1,
            nonce: privateConfig.data.nonce,
            ok: false,
            error: e instanceof Error ? e.message : 'Encrypted setup failed',
          }),
        );
      return true;
    }
    const command = extensionCommandSchema.safeParse(message);
    if (command.success) {
      void (async () => {
        const config = await connectionConfig();
        if (command.data.accountId !== config.accountId)
          throw new Error(
            'Website und Erweiterung verwenden verschiedene Konten. Bitte mit demselben Konto verbinden.',
          );
        if (command.data.kind === 'back-on-track/file-check-status')
          return syncState();
        await requireIlias();
        if (command.data.kind === 'back-on-track/file-check-details') {
          if (!command.data.courseSourceId)
            throw new Error('Bitte einen Kurs auswählen.');
          return {
            fileDetails: await liveFileDetails(
              config.accountId,
              command.data.courseSourceId,
            ),
          };
        }
        if (command.data.kind === 'back-on-track/check-files') {
          await runFileCheck();
          return syncState();
        }
        if (command.data.kind === 'back-on-track/enable-file-checks') {
          await enableDailySync();
          return syncState();
        }
        if (command.data.kind === 'back-on-track/disable-file-checks') {
          await disableDailySync();
          return syncState();
        }
        return runSync(
          command.data.kind === 'back-on-track/discover'
            ? 'discovery'
            : 'dashboard',
        );
      })()
        .then((state) =>
          respond({
            version: 2,
            nonce: command.data.nonce,
            ok: true,
            ...(state ?? {}),
          }),
        )
        .catch((e: unknown) =>
          respond({
            version: 2,
            nonce: command.data.nonce,
            ok: false,
            error:
              e instanceof Error ? e.message : 'Synchronisation fehlgeschlagen',
          }),
        );
      return true;
    }
    const request = syncRequestSchema.safeParse(message);
    if (!request.success) return false;
    const nonce = request.data.nonce;
    void importerStorage.get('pending').then(
      ({ pending }) => {
        const parsed = importSchema.safeParse(pending);
        respond(
          parsed.success
            ? {
                kind: 'back-on-track/response',
                version: 1,
                nonce,
                payload: parsed.data,
              }
            : {
                kind: 'back-on-track/error',
                version: 1,
                nonce,
                error: 'Zuerst eine ILIAS-Seite mit der Erweiterung lesen.',
              },
        );
      },
      () =>
        respond({
          kind: 'back-on-track/error',
          version: 1,
          nonce,
          error: 'Der Erweiterungsspeicher ist nicht lesbar.',
        }),
    );
    return true;
  },
);
