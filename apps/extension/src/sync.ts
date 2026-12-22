import { AUTOMATIC_CHECKS_PAUSED, PAUSED_MESSAGE } from './automatic-checks';
import { importerStorage } from './private-storage';
import { encryptedExtensionApi } from './private-sync';
import { z } from 'zod';
import {
  integrationSettingsSchema,
  isSolutionDocument,
  integrationCourseSchema,
  pushMessage,
  safeDiagnostic,
  fileCheckRequestSchema,
  fileCheckReceiptSchema,
  fileCheckStatusSchema,
  type FileCheckRequest,
  type FileCheckEvent,
  MATERIAL_ROLES,
  materialChoice,
  discoveryLabels,
  externalInventoryUrl,
} from '../../../packages/domain/src/index';
import { KIT_ORIGIN, type IliasLink } from '../../../packages/ilias/src/index';
import {
  CRAWL_LIMITS,
  type CachedPage,
} from '../../../packages/ilias/src/crawl';
import type { SyncMode } from './messages';
import {
  readInventory,
  newInventoryCheckpoint,
  inventoryCheckpointSchema,
  inventoryDetails,
} from '../../../packages/ilias/src/inventory';
import { createBrowserReader } from './browser-reader';
import {
  enqueueLocalAI,
  flushLocalAI,
  localAISettings,
  beginLocalSourceDiscovery,
  endLocalSourceDiscovery,
} from './local-ai';
type ScanResult = Awaited<
  ReturnType<ReturnType<typeof createBrowserReader>['scan']>
>;
declare const __APP_ORIGIN__: string;
const configSchema = z.object({
  accountId: z.string().uuid(),
  settings: integrationSettingsSchema,
  courses: z.array(integrationCourseSchema),
});
class BackendError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
async function api(path: string, method = 'GET', body?: unknown) {
  const encrypted = await encryptedExtensionApi(path, method, body, rawApi);
  return encrypted.handled ? encrypted.value : rawApi(path, method, body);
}
async function rawApi(path: string, method = 'GET', body?: unknown) {
  const stored = await importerStorage.get('connectionToken');
  if (typeof stored.connectionToken !== 'string')
    throw new Error('Erweiterung zuerst mit einem Verbindungscode koppeln.');
  const response = await fetch(`${__APP_ORIGIN__}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${stored.connectionToken}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(30000),
  });
  const raw: unknown = await response.json().catch(() => null);
  if (response.status === 401 || response.status === 403)
    throw new Error(
      'Verbindung abgelaufen oder widerrufen. In Back on Track einen neuen Verbindungscode erstellen und unter Einstellungen verbinden.',
    );
  if (!response.ok)
    throw new BackendError(
      raw && typeof raw === 'object' && 'error' in raw
        ? String(raw.error)
        : `Backend HTTP ${response.status}`,
      response.status,
    );
  return raw;
}
let running = false;
let operation: 'sync' | 'files' | null = null;
const MAX_FAILURE_PAUSE_MS = 5 * 60000;
const DAILY_INTERVAL_MS = 24 * 60 * 60000;
const CLEARED_RETRY_PAUSE = {
  backoffUntil: 0,
  backoffKind: null,
  backoffCause: null,
  failures: 0,
};
function knownPauseKind(kind: unknown) {
  return kind === 'server-response' || kind === 'scan-failure';
}
function retryMessage(until: number, reason: string) {
  const time = new Date(until).toLocaleTimeString('de-DE', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
  const minutes = Math.ceil(seconds / 60);
  const remaining =
    seconds < 60
      ? `${seconds} Sek.`
      : minutes < 60
        ? `${minutes} Min.`
        : `${Math.floor(minutes / 60)} Std. ${minutes % 60} Min.`;
  return `${reason} Erneut ab ${time} (noch ${remaining}). Erneutes Klicken verlängert die Pause nicht.`;
}
function activePause(state: Record<string, unknown>) {
  const until = Number(state.backoffUntil);
  if (!Number.isFinite(until) || until <= Date.now()) return null;
  if (!knownPauseKind(state.backoffKind))
    return 'Gespeicherte Pause einer älteren Erweiterung; Ursache unbekannt. Manuelles Synchronisieren setzt diese Pause zurück.';
  if (state.backoffKind === 'scan-failure')
    return `Lokale Fehlerpause der Erweiterung. ${typeof state.backoffCause === 'string' ? `Letzter Fehler: ${safeDiagnostic(state.backoffCause)} ` : ''}Manuelles Synchronisieren versucht es erneut.`;
  const reason =
    state.backoffKind === 'server-response'
      ? 'Pause nach ILIAS-Antwort HTTP 429/503.'
      : 'Lokale Fehlerpause der Erweiterung.';
  const cause =
    typeof state.backoffCause === 'string' && state.backoffCause
      ? ` Letzter Fehler: ${safeDiagnostic(state.backoffCause)}`
      : '';
  return retryMessage(until, reason + cause);
}
export async function currentSyncStatus() {
  const state = await importerStorage.get([
    'syncStatus',
    'backoffUntil',
    'backoffKind',
    'backoffCause',
    'syncLease',
  ]);
  const pause = activePause(state);
  if (state.backoffKind === 'server-response' && pause) return pause;
  if (!running && state.syncLease)
    return 'Die letzte Synchronisation wurde unterbrochen. Klicke „Dashboard lesen & synchronisieren“, um sie erneut zu starten.';
  return (
    pause ?? (typeof state.syncStatus === 'string' ? state.syncStatus : null)
  );
}
export async function syncState() {
  const message = await currentSyncStatus();
  const state = await importerStorage.get([
    'dailySyncEnabled',
    'fileCheckStatus',
    'lastFileCheckSuccess',
  ]);
  return {
    running,
    message,
    automatic: state.dailySyncEnabled === true,
    operation,
    fileStatus:
      typeof state.fileCheckStatus === 'string' ? state.fileCheckStatus : null,
    lastFileCheckSuccess: Number(state.lastFileCheckSuccess ?? 0),
  };
}
export async function enableDailySync() {
  if (AUTOMATIC_CHECKS_PAUSED) throw new Error(PAUSED_MESSAGE);
  await connectionConfig();
  if (!(await chrome.permissions.contains({ origins: [KIT_ORIGIN + '/*'] })))
    throw new Error(
      'In der Erweiterung zuerst den ILIAS-Zugriff für die Dateiprüfung erlauben.',
    );
  await chrome.alarms.create('ilias-files', { periodInMinutes: 60 });
  await importerStorage.set({
    dailySyncEnabled: true,
    syncStatus:
      'Tägliche Dateiprüfung aktiviert. Ohne KI; Browser geöffnet und in ILIAS angemeldet lassen.',
  });
}
export async function disableDailySync() {
  await importerStorage.set({
    dailySyncEnabled: false,
    syncStatus:
      'Tägliche Dateiprüfung deaktiviert. Manuelle Dateiprüfung und KI-Synchronisation bleiben verfügbar.',
  });
}
export async function resetLocalRetryPause() {
  const state = await importerStorage.get([
    'backoffUntil',
    'backoffKind',
    'syncLease',
  ]);
  if (
    state.backoffKind === 'server-response' &&
    Number(state.backoffUntil) > Date.now()
  )
    throw new Error(activePause(state)!);
  if (running) throw new Error('Eine Prüfung läuft bereits.');
  if (state.syncLease) await chrome.storage.local.remove('syncLease');
  await importerStorage.set({
    ...CLEARED_RETRY_PAUSE,
    syncStatus:
      'Alte/lokale Fehlerpause zurückgesetzt. ILIAS öffnen und erneut prüfen. Der Mindestabstand von einer Minute bleibt bestehen.',
  });
}
export async function runSync(
  mode: SyncMode,
  automatic = false,
  activeTabId?: number,
) {
  if (automatic) return runFileCheck(true);
  if (running) throw new Error('Eine Prüfung läuft bereits.');
  running = true;
  operation = 'sync';
  const leaseId = crypto.randomUUID();
  let scanning = false;
  let reader: ReturnType<typeof createBrowserReader> | undefined;
  try {
    const stored = await importerStorage.get([
      'syncLease',
      'backoffUntil',
      'backoffKind',
      'backoffCause',
      'lastAttempt',
      'pageCache',
      'cursor',
      'failures',
      'dailySyncEnabled',
    ]);
    // Only this service worker runs syncs. A saved lease without a live run is
    // left over from an interrupted worker, so it must not disable recovery.
    if (stored.syncLease) await chrome.storage.local.remove('syncLease');
    if (stored.backoffKind !== 'server-response' && activePause(stored)) {
      // A manual retry recovers local errors; server pauses retain their deadline.
      await importerStorage.set(CLEARED_RETRY_PAUSE);
      Object.assign(stored, CLEARED_RETRY_PAUSE);
    }
    const pause = activePause(stored);
    if (pause) throw new Error(pause);
    let config = await connectionConfig();
    await flushPendingUploads(config.accountId);
    // Preserve an existing opt-in once; future choices belong to this browser.
    const dailyEnabled =
      typeof stored.dailySyncEnabled === 'boolean'
        ? stored.dailySyncEnabled
        : config.settings.automatic;
    if (typeof stored.dailySyncEnabled !== 'boolean')
      await importerStorage.set({ dailySyncEnabled: dailyEnabled });
    if (Date.now() - Number(stored.lastAttempt ?? 0) < 60000)
      throw new Error(
        retryMessage(
          Number(stored.lastAttempt) + 60000,
          'Bitte eine Minute zwischen Prüfungen warten.',
        ),
      );
    const permission = await chrome.permissions.contains({
      origins: [`${KIT_ORIGIN}/*`],
    });
    if (!permission)
      throw new Error(
        'ILIAS-Zugriff fehlt. In der Erweiterung auf „Dashboard lesen & synchronisieren“ klicken und den Zugriff erlauben.',
      );
    await importerStorage.set({
      syncLease: { id: leaseId, until: Date.now() + 5 * 60000 },
      lastAttempt: Date.now(),
      syncStatus: 'ILIAS wird geprüft …',
    });
    scanning = true;
    const discoverer =
      mode === 'discovery'
        ? undefined
        : await beginLocalSourceDiscovery(config.accountId);
    reader = createBrowserReader(activeTabId, discoverer);
    const scanPage = async (
      scanMode: 'discovery' | 'sync',
      courses: IliasLink[],
      cache: Record<string, CachedPage>,
    ): Promise<ScanResult> => {
      scanning = true;
      const scan = await reader!.scan(scanMode, courses, cache);
      scanning = false;
      await importerStorage.set({
        pageCache: scan.cache,
        backoffUntil: scan.backoffUntil ?? 0,
        backoffKind: scan.backoffUntil ? 'server-response' : null,
        backoffCause: null,
      });
      return scan;
    };
    let discovery: ScanResult | undefined;
    if (mode !== 'discovery') {
      await importerStorage.set({
        syncStatus: 'Dashboard-Favoriten werden gelesen …',
      });
      discovery = await scanPage(
        'discovery',
        [],
        (stored.pageCache ?? {}) as Record<string, CachedPage>,
      );
      if (discovery.backoffUntil)
        throw new Error(
          activePause(
            await importerStorage.get(['backoffUntil', 'backoffKind']),
          )!,
        );
      if (
        !discovery.discovery.sourceFound ||
        (!discovery.discovery.courses.length &&
          !discovery.discovery.emptyConfirmed)
      )
        throw new Error(
          discovery.warnings.join(' ') ||
            'Keine Favoriten-Kurse erkannt. Dashboard mit sichtbaren Favoriten öffnen.',
        );
      await publishDiscovery(discovery, config.accountId);
      config = await connectionConfig();
    }
    if (
      discovery &&
      discovery.discovery.courses.some(
        (f) => !config.courses.some((c) => c.source_id === f.id && c.available),
      )
    )
      throw new Error(
        'Favoriten noch nicht in der Cloud bestätigt. Bitte erneut synchronisieren.',
      );
    const selected = config.courses.filter(
      (c) =>
        c.available &&
        (!discovery ||
          discovery.discovery.courses.some(
            (favorite) => favorite.id === c.source_id,
          )),
    );
    if (mode === 'discovery') {
      const scan = await scanPage(
        'discovery',
        [],
        (stored.pageCache ?? {}) as Record<string, CachedPage>,
      );
      await publishDiscovery(scan, config.accountId);
      await importerStorage.set({
        syncStatus:
          `${scan.discovery.courses.length} Kurse aus Dashboard-Favoriten erkannt. ${scan.complete ? 'In der Übersicht verfügbar.' : 'Erkennung unvollständig.'} ${scan.warnings.join(' ')}`.trim(),
        lastSuccess: scan.complete ? Date.now() : null,
        failures: 0,
      });
      return;
    }
    // Explicit manual sync processes courses in serial, bounded crawls.
    const cursor = Number(stored.cursor ?? 0) % Math.max(1, selected.length);
    const ordered = [...selected.slice(cursor), ...selected.slice(0, cursor)];
    const courseResults: ScanResult['batch']['courses'] = [];
    const warnings = [...(discovery?.warnings ?? [])];
    let cache =
      discovery?.cache ??
      ((stored.pageCache ?? {}) as Record<string, CachedPage>);
    let complete = discovery?.complete ?? true;
    let processed = 0;
    let serverPause: string | null = null;
    for (let offset = 0; offset < ordered.length; offset += 10) {
      const batchCourses = ordered.slice(offset, offset + 10);
      const links: IliasLink[] = batchCourses.map((c) => ({
        id: c.source_id,
        type: 'crs',
        title: c.title,
        url: c.url,
        uploadedOn: null,
        ...(MATERIAL_ROLES.some(
          (role) => materialChoice(c.material_sources, role).url,
        )
          ? {
              materialRoots: MATERIAL_ROLES.flatMap((role) => {
                const choice = materialChoice(c.material_sources, role);
                return choice.status === 'confirmed' && choice.url
                  ? [
                      {
                        url: choice.url,
                        title: discoveryLabels[role],
                      },
                    ]
                  : [];
              }),
            }
          : {}),
      }));
      await importerStorage.set({
        syncStatus: `${selected.length} Favoriten-Kurse. Materialien werden gelesen … (${processed}/${selected.length})`,
      });
      const scan = await scanPage('sync', links, cache);
      if (scan.backoffUntil)
        serverPause = activePause({
          backoffUntil: scan.backoffUntil,
          backoffKind: 'server-response',
        });
      const results = scan.batch.courses.filter((c) =>
        links.some((l) => l.id === c.id),
      );
      if (!results.length)
        throw new Error(
          serverPause ??
            `Keine Kursseiten gelesen. ${scan.warnings.join(' ')}`.trim(),
        );
      await publishMaterials(
        { ...scan.batch, courses: results },
        config.accountId,
      );
      courseResults.push(...results);
      warnings.push(...scan.warnings);
      complete = complete && scan.complete && results.length === links.length;
      cache = scan.cache;
      processed += batchCourses.length;
      await importerStorage.set({ cursor: cursor + processed });
      if (scan.backoffUntil) {
        complete = false;
        await api('/api/integration/report', 'POST', {
          error: 'ILIAS begrenzt Anfragen. Erweiterung pausiert.',
        }).catch(() => {});
        break;
      }
      // Preserve request spacing across consecutive crawls as well.
      if (processed < selected.length)
        await new Promise((resolve) =>
          setTimeout(resolve, CRAWL_LIMITS.delayMs),
        );
    }
    if (!complete && !warnings.length)
      warnings.push(
        'Einige Kursseiten konnten nicht vollständig gelesen werden.',
      );
    const materialCount = courseResults.reduce(
      (total, c) =>
        total + c.documents.filter((d) => !isSolutionDocument(d)).length,
      0,
    );
    await retryLocalAI().catch(() => {});
    const summary = `${courseResults.length} ${courseResults.length === 1 ? 'Kurs' : 'Kurse'} geprüft · ${materialCount} ${materialCount === 1 ? 'Material' : 'Materialien'} gelesen.`;
    const remaining = selected.length - processed;
    await importerStorage.set({
      syncStatus: `${summary} ${warnings.length ? `Teilweise geprüft: ${warnings.join(' ')}` : 'In Back on Track gespeichert.'}${remaining > 0 ? ` ${remaining} weitere Kurse folgen beim nächsten Lesen.` : ''}${serverPause ? ` ${serverPause}` : ''}`,
      lastSuccess: complete ? Date.now() : null,
      failures: 0,
    });
  } catch (e) {
    const message = safeDiagnostic(e);
    if (!scanning) {
      // Waiting, missing permissions/tabs and backend errors are not failed
      // ILIAS requests. In particular, retries during a pause must not extend it.
      await importerStorage.set({ syncStatus: message });
      throw new Error(message);
    }
    const state = await importerStorage.get(['failures', 'backoffUntil']);
    const failures = Number(state.failures ?? 0) + 1;
    const backoffUntil = Math.max(
      Number(state.backoffUntil ?? 0),
      Date.now() +
        Math.min(MAX_FAILURE_PAUSE_MS, 60000 * 2 ** Math.min(failures, 10)),
    );
    const status = retryMessage(
      backoffUntil,
      `Lokale Fehlerpause der Erweiterung. Letzter Fehler: ${message}`,
    );
    await importerStorage.set({
      syncStatus: status,
      failures,
      backoffUntil,
      backoffKind: 'scan-failure',
      backoffCause: message,
    });
    throw new Error(status);
  } finally {
    try {
      await reader?.close().catch(() => {});
      await endLocalSourceDiscovery();
      const current = await importerStorage.get('syncLease');
      const lease = z.object({ id: z.string() }).safeParse(current.syncLease);
      if (lease.success && lease.data.id === leaseId)
        await chrome.storage.local.remove('syncLease');
    } finally {
      running = false;
      operation = null;
    }
  }
}
export async function connectionConfig() {
  const config = configSchema.parse(await api('/api/integration'));
  const stored = await importerStorage.get('connectionAccount');
  if (stored.connectionAccount && stored.connectionAccount !== config.accountId)
    throw new Error(
      'Die Verbindung gehört zu einem anderen Konto. Erweiterung neu verbinden.',
    );
  await importerStorage.set({ connectionAccount: config.accountId });
  return config;
}
let uploading: Promise<void> | null = null;
export async function flushPendingUploads(accountId?: string) {
  if (uploading) return uploading;
  uploading = (async () => {
    // Nothing queued: no need to ask the server anything (this runs every minute).
    const queued = await importerStorage.get('pendingUploads');
    if (!Array.isArray(queued.pendingUploads) || !queued.pendingUploads.length)
      return;
    const account = accountId ?? (await connectionConfig()).accountId;
    while (true) {
      const state = await importerStorage.get('pendingUploads');
      const queue = z
        .array(
          z.object({
            requestId: z.string().uuid(),
            accountId: z.string().uuid(),
            batch: z.unknown(),
          }),
        )
        .catch([])
        .parse(state.pendingUploads);
      const pending = queue.find((p) => p.accountId === account);
      if (!pending) break;
      const batch = pending.batch as ScanResult['batch'];
      const applied = z
        .object({
          revision: z.number().int(),
          documents: z.number().int(),
          acceptedCourseIds: z.array(z.string()),
          events: z.array(
            z.object({
              id: z.string(),
              key: z.string(),
              courseId: z.string(),
              courseSourceId: z.string(),
              documentSourceId: z.string(),
              title: z.string(),
              category: z.string(),
              url: z.string(),
              createdAt: z.string(),
              previews: z.boolean(),
            }),
          ),
        })
        .parse(
          await api('/api/integration/sync', 'POST', {
            ...batch,
            requestId: pending.requestId,
            accountId: account,
          }),
        );
      const count = batch.courses.reduce(
        (n, c) => n + new Set(c.documents.map((d) => d.id)).size,
        0,
      );
      if (
        applied.documents !== count ||
        batch.courses.some((c) => !applied.acceptedCourseIds.includes(c.id))
      )
        throw new Error(
          'Cloud hat nicht alle gelesenen Materialien bestätigt. Upload bleibt gespeichert und wird erneut versucht.',
        );
      const current = await importerStorage.get('pendingUploads');
      // The original inventory is already acknowledged. Local inference never
      // delays its upload or shares ILIAS authentication with the model engine.
      if (!batch.courses.some((course) => course.sourceDiscovery))
        await enqueueLocalAI(account, batch).catch(async () => {
          await importerStorage.set({
            localAIStatus:
              'Lokale Zuordnung konnte nicht vorgemerkt werden. Die nächste Synchronisation versucht es erneut.',
          });
        });
      const retained = ((current.pendingUploads as typeof queue) ?? []).filter(
        (p) => p.requestId !== pending.requestId,
      );
      await importerStorage.set({
        pendingUploads: retained,
        lastCommittedRevision: applied.revision,
      });
      await desktopNotifications(applied.events).catch(() => {});

      if (!running)
        await importerStorage.set({
          syncStatus: `${batch.courses.reduce((total, c) => total + c.documents.filter((d) => !isSolutionDocument(d)).length, 0)} Materialien in Back on Track gespeichert. Die Übersicht aktualisiert sich automatisch.`,
        });
    }
  })().finally(() => {
    uploading = null;
  });
  return uploading;
}
async function publishMaterials(batch: ScanResult['batch'], accountId: string) {
  const state = await importerStorage.get('pendingUploads');
  const queue = Array.isArray(state.pendingUploads) ? state.pendingUploads : [];
  await importerStorage.set({
    pendingUploads: [
      ...queue,
      { requestId: crypto.randomUUID(), accountId, batch },
    ],
  });
  await chrome.alarms.create('ilias-upload', { periodInMinutes: 1 });
  try {
    await flushPendingUploads(accountId);
  } catch {
    throw new Error(
      'Materialien gelesen und auf diesem Gerät gesichert. Cloud nicht erreichbar; Upload wird automatisch erneut versucht.',
    );
  }
}
async function publishDiscovery(scan: ScanResult, accountId: string) {
  await api('/api/integration/discovery', 'POST', {
    accountId,
    coverage: scan.discovery.coverage,
    scope: scan.discovery.scope,
    complete: scan.complete,
    sourceFound: scan.discovery.sourceFound,
    emptyConfirmed: scan.discovery.emptyConfirmed,
    courses: scan.discovery.courses.map((c) => ({
      id: c.id,
      title: c.title,
      url: c.url,
    })),
  });
}
export async function desktopNotifications(events: FileCheckEvent[]) {
  if (!(await chrome.permissions.contains({ permissions: ['notifications'] })))
    return;
  const stored = await importerStorage.get('desktopSeen');
  const privateAccount = await importerStorage.isPrivate();
  const seen = z
    .record(z.string(), z.object({ url: z.string(), at: z.number() }))
    .catch({})
    .parse(stored.desktopSeen);
  for (const event of events) {
    if (seen[event.id]) continue;
    seen[event.id] = { url: event.url, at: Date.now() };
    await importerStorage.set({ desktopSeen: seen });
    const payload = pushMessage(event, event.previews && !privateAccount);
    await chrome.notifications.create(`bot:${event.id}`, {
      type: 'basic',
      iconUrl: 'icon-192.png',
      title: payload.title,
      message: payload.body,
    });
  }
  const retained = Object.fromEntries(
    Object.entries(seen)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, 500),
  );
  await importerStorage.set({ desktopSeen: retained });
}
const fileWorkSchema = z.object({
  accountId: z.string().uuid(),
  baseRevision: z.number().int().nonnegative(),
  requestId: z.string().uuid(),
  checkpoint: inventoryCheckpointSchema,
});
type FileWork = z.infer<typeof fileWorkSchema>;
export async function liveFileDetails(accountId: string, courseId: string) {
  const work = await fileWork();
  const current = work[courseId];
  if (!current || current.accountId !== accountId) return null;
  const pending = await importerStorage.get('fileCheckUploads');
  const uploading = z
    .array(fileCheckRequestSchema)
    .catch([])
    .parse(pending.fileCheckUploads)
    .some(
      (item) =>
        item.accountId === accountId &&
        item.courseSourceId === courseId &&
        item.requestId === current.requestId &&
        item.complete,
    );
  return inventoryDetails(current.checkpoint, uploading);
}
async function fileWork() {
  const stored = await importerStorage.get('fileCheckWork');
  return z
    .record(z.string(), fileWorkSchema)
    .catch({})
    .parse(stored.fileCheckWork);
}
let fileUploading: Promise<void> | null = null;
export async function flushFileCheckUploads(accountId?: string) {
  if (fileUploading) return fileUploading;
  fileUploading = (async () => {
    const queued = await importerStorage.get('fileCheckUploads');
    if (
      !Array.isArray(queued.fileCheckUploads) ||
      !queued.fileCheckUploads.length
    )
      return;
    const account = accountId ?? (await connectionConfig()).accountId;
    while (true) {
      const stored = await importerStorage.get('fileCheckUploads');
      const queue = z
        .array(fileCheckRequestSchema)
        .catch([])
        .parse(stored.fileCheckUploads);
      const pending = queue.find((item) => item.accountId === account);
      if (!pending) return;
      let receipt: z.infer<typeof fileCheckReceiptSchema>;
      try {
        receipt = fileCheckReceiptSchema.parse(
          await api('/api/integration/file-checks', 'POST', pending),
        );
        if (
          receipt.requestId !== pending.requestId ||
          receipt.complete !== pending.complete ||
          (pending.complete &&
            receipt.files !==
              pending.entries.filter((entry) => entry.type === 'file').length)
        )
          throw new Error(
            'Cloud hat das Dateiinventar nicht vollständig bestätigt.',
          );
      } catch (error) {
        if (
          error instanceof BackendError &&
          [404, 409].includes(error.status)
        ) {
          const current = await importerStorage.get('fileCheckUploads');
          const work = await fileWork();
          if (work[pending.courseSourceId]?.requestId === pending.requestId)
            delete work[pending.courseSourceId];
          await importerStorage.set({
            fileCheckWork: work,
            fileCheckUploads: z
              .array(fileCheckRequestSchema)
              .catch([])
              .parse(current.fileCheckUploads)
              .filter((q) => q.requestId !== pending.requestId),
          });
        }
        throw error;
      }
      // A receipt is durable before any desktop notification is attempted.
      await desktopNotifications(receipt.events).catch(() => {});
      const current = await importerStorage.get('fileCheckUploads');
      const work = await fileWork();
      if (
        receipt.complete &&
        work[pending.courseSourceId]?.requestId === pending.requestId
      )
        delete work[pending.courseSourceId];
      await importerStorage.set({
        fileCheckWork: work,
        fileCheckUploads: z
          .array(fileCheckRequestSchema)
          .catch([])
          .parse(current.fileCheckUploads)
          .filter((q) => q.requestId !== pending.requestId),
      });
    }
  })().finally(() => {
    fileUploading = null;
  });
  return fileUploading;
}
async function publishFileCheck(request: FileCheckRequest) {
  const state = await importerStorage.get('fileCheckUploads');
  const queue = z
    .array(fileCheckRequestSchema)
    .catch([])
    .parse(state.fileCheckUploads);
  await importerStorage.set({ fileCheckUploads: [...queue, request] });
  await chrome.alarms.create('ilias-upload', { periodInMinutes: 1 });
  await flushFileCheckUploads(request.accountId);
}
export async function runFileCheck(automatic = false) {
  if (running) {
    if (automatic) return;
    throw new Error('Eine Prüfung läuft bereits.');
  }
  running = true;
  operation = 'files';
  let reader: ReturnType<typeof createBrowserReader> | undefined;
  const leaseId = crypto.randomUUID();
  const report = async (message: string) =>
    importerStorage.set({ fileCheckStatus: message, syncStatus: message });
  try {
    const stored = await importerStorage.get([
      'dailySyncEnabled',
      'lastAttempt',
      'backoffUntil',
      'backoffKind',
      'backoffCause',
      'lastFileCheckSuccess',
    ]);
    if (
      automatic &&
      (AUTOMATIC_CHECKS_PAUSED || stored.dailySyncEnabled === false)
    )
      return;
    if (stored.backoffKind === 'server-response' && activePause(stored)) {
      if (automatic) return;
      throw new Error(activePause(stored)!);
    }
    if (automatic && Number(stored.backoffUntil ?? 0) > Date.now()) return;
    const config = await connectionConfig();
    const enabled =
      typeof stored.dailySyncEnabled === 'boolean'
        ? stored.dailySyncEnabled
        : config.settings.automatic;
    if (typeof stored.dailySyncEnabled !== 'boolean')
      await importerStorage.set({ dailySyncEnabled: enabled });
    await flushFileCheckUploads(config.accountId);
    const work = await fileWork();
    const unfinished = Object.values(work).some(
      (item) =>
        item.accountId === config.accountId && item.checkpoint.queue.length > 0,
    );
    if (
      automatic &&
      (!enabled ||
        (!unfinished &&
          Date.now() - Number(stored.lastFileCheckSuccess ?? 0) <
            DAILY_INTERVAL_MS))
    )
      return;
    if (Date.now() - Number(stored.lastAttempt ?? 0) < 60000) {
      if (automatic) return;
      throw new Error('Bitte eine Minute zwischen ILIAS-Prüfungen warten.');
    }
    if (!(await chrome.permissions.contains({ origins: [KIT_ORIGIN + '/*'] })))
      throw new Error(
        'ILIAS-Zugriff fehlt. In der Erweiterung „Jetzt auf neue Dateien prüfen“ öffnen und Zugriff erlauben.',
      );
    await importerStorage.set({
      syncLease: { id: leaseId, until: Date.now() + 5 * 60000 },
      lastAttempt: Date.now(),
      ...CLEARED_RETRY_PAUSE,
    });
    await report('Dateiprüfung ohne KI: Dashboard-Favoriten werden gelesen …');
    reader = createBrowserReader(undefined, undefined, async (origin) => {
      const stored = await importerStorage.get('externalAccessNeeded');
      const previous = stored.externalAccessNeeded as
        { accountId?: string; origins?: string[] } | undefined;
      await importerStorage.set({
        externalAccessNeeded: {
          accountId: config.accountId,
          origins: [
            ...new Set([
              ...(previous?.accountId === config.accountId
                ? (previous.origins ?? [])
                : []),
              origin,
            ]),
          ].slice(0, 100),
        },
      });
    });
    const favorites = await reader.scan('discovery', [], {});
    if (favorites.backoffUntil) {
      await importerStorage.set({
        backoffUntil: favorites.backoffUntil,
        backoffKind: 'server-response',
      });
      throw new Error(
        'ILIAS bittet um eine Pause. Dateiprüfung wird später fortgesetzt.',
      );
    }
    if (
      !favorites.discovery.sourceFound ||
      (!favorites.discovery.courses.length &&
        !favorites.discovery.emptyConfirmed)
    )
      throw new Error(
        'Keine vollständigen Favoriten erkannt. In ILIAS anmelden und Dashboard prüfen.',
      );
    await publishDiscovery(favorites, config.accountId);
    const heads = z
      .object({ courses: z.array(fileCheckStatusSchema) })
      .parse(await api('/api/integration/file-checks')).courses;
    let complete = favorites.complete;
    let checked = 0,
      totalFiles = 0;
    const warnings: string[] = [...favorites.warnings];
    // Retire checkpoints for courses no longer in the observed favorites only after confirmed discovery.
    if (favorites.complete)
      for (const id of Object.keys(work))
        if (
          work[id]?.accountId === config.accountId &&
          !favorites.discovery.courses.some((course) => course.id === id)
        )
          delete work[id];
    await importerStorage.set({ fileCheckWork: work });
    for (const course of favorites.discovery.courses) {
      const head = heads.find((h) => h.course_source_id === course.id);
      if (
        automatic &&
        !work[course.id] &&
        head?.last_success_at &&
        Date.now() - Date.parse(head.last_success_at) < DAILY_INTERVAL_MS
      ) {
        checked++;
        totalFiles += head.file_count;
        continue;
      }
      let pending = work[course.id];
      if (
        !pending ||
        pending.checkpoint.readerVersion !== 2 ||
        pending.accountId !== config.accountId ||
        pending.baseRevision !== (head?.revision ?? 0) ||
        Date.now() - pending.checkpoint.startedAt >= DAILY_INTERVAL_MS
      ) {
        pending = {
          accountId: config.accountId,
          baseRevision: head?.revision ?? 0,
          requestId: crypto.randomUUID(),
          checkpoint: newInventoryCheckpoint(course),
        };
        work[course.id] = pending;
        await importerStorage.set({ fileCheckWork: work });
      }
      const current: FileWork = pending;
      await report(
        `Dateiprüfung ohne KI: ${course.title} (${checked + 1}/${favorites.discovery.courses.length}) · ${head?.baseline_at ? 'Neue Dateien suchen' : 'Ausgangsbasis anlegen'} …`,
      );
      const inventory = await readInventory(course, current.checkpoint, {
        readPage: reader.readInventoryPage,
        now: () => Date.now(),
        wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        save: async (checkpoint) => {
          current.checkpoint = checkpoint;
          await importerStorage.set({
            fileCheckWork: work,
            syncLease: { id: leaseId, until: Date.now() + 5 * 60000 },
          });
          await report(
            `Dateiprüfung: ${course.title} · ${checkpoint.visited.length} Seiten gelesen · ${checkpoint.entries.filter((entry) => entry.type === 'file').length} Dateien · ${checkpoint.queue.length} Links offen …`,
          );
        },
      });
      current.checkpoint = inventory.checkpoint;
      await importerStorage.set({ fileCheckWork: work });
      if (inventory.backoffUntil)
        await importerStorage.set({
          backoffUntil: inventory.backoffUntil,
          backoffKind: 'server-response',
        });
      await publishFileCheck(
        fileCheckRequestSchema.parse({
          version: 1,
          accountId: config.accountId,
          requestId: inventory.complete
            ? current.requestId
            : crypto.randomUUID(),
          courseSourceId: course.id,
          baseRevision: current.baseRevision,
          complete: inventory.complete,
          entries: current.checkpoint.entries,
          warnings: inventory.warnings,
          scan: (() => {
            const { startedAt, updatedAt, pages, pending, failure } =
              inventoryDetails(current.checkpoint, inventory.complete);
            return { startedAt, updatedAt, pages, pending, failure };
          })(),
        }),
      );
      if (inventory.complete) delete work[course.id];
      complete = complete && inventory.complete;
      totalFiles += inventory.complete
        ? inventory.checkpoint.entries.filter((entry) => entry.type === 'file')
            .length
        : (head?.file_count ?? 0);
      warnings.push(...inventory.warnings);
      checked++;
      if (inventory.backoffUntil || inventory.stopped) break;
    }
    complete = complete && checked === favorites.discovery.courses.length;
    if (complete)
      await importerStorage.set({ lastFileCheckSuccess: Date.now() });
    await report(
      `${checked} Favoriten-Kurse · ${totalFiles} Dateien. ${complete ? 'Dateiinventar gespeichert. Neue Dateien stehen im Benachrichtigungsverlauf.' : 'Teilweise geprüft: ' + [...new Set(warnings)].join(' ').slice(0, 1400)}`,
    );
  } catch (error) {
    const message = safeDiagnostic(error);
    await report(message);
    throw new Error(message);
  } finally {
    await reader?.close().catch(() => {});
    const lease = await importerStorage.get('syncLease');
    if ((lease.syncLease as { id?: string } | undefined)?.id === leaseId)
      await chrome.storage.local.remove('syncLease');
    running = false;
    operation = null;
  }
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'ilias-files' || alarm.name === 'ilias-sync') {
    if (AUTOMATIC_CHECKS_PAUSED) void chrome.alarms.clear(alarm.name);
    else void checkDailyFiles();
  }
  if (alarm.name === 'ilias-upload') {
    void flushPendingUploads().catch(() => {});
    void flushFileCheckUploads().catch(() => {});
  }
});
// Inference may only be called from an explicit manual sync/retry action.
export async function retryLocalAI() {
  const settings = await localAISettings();
  if (!settings.enabled || !settings.modelId) return;
  const { accountId } = await connectionConfig();
  await flushLocalAI(accountId, (body) =>
    api('/api/integration/local-classification', 'POST', body),
  );
}
async function checkDailyFiles() {
  const state = await importerStorage.get('connectionToken');
  if (typeof state.connectionToken === 'string')
    await runFileCheck(true).catch(() => {});
}
async function restoreAlarms() {
  await chrome.alarms.clear('ilias-sync');
  // Queued results still upload to Back on Track; this never contacts ILIAS.
  await chrome.alarms.create('ilias-upload', { periodInMinutes: 1 });
  await flushPendingUploads().catch(() => {});
  await flushFileCheckUploads().catch(() => {});
  if (AUTOMATIC_CHECKS_PAUSED) {
    await chrome.alarms.clear('ilias-files');
    return;
  }
  await chrome.alarms.create('ilias-files', { periodInMinutes: 60 });
  await checkDailyFiles();
}
chrome.runtime.onInstalled.addListener(() => {
  void restoreAlarms().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  void restoreAlarms().catch(() => {});
});
chrome.notifications?.onClicked.addListener((id) => {
  void (async () => {
    if (!id.startsWith('bot:')) return;
    const stored = await importerStorage.get('desktopSeen');
    const entries = z
      .record(z.string(), z.object({ url: z.string(), at: z.number() }))
      .catch({})
      .parse(stored.desktopSeen);
    const target = entries[id.slice(4)]?.url;
    if (
      target &&
      (/^https:\/\/ilias\.studium\.kit\.edu\/goto\.php\/[a-z]+\/\d+$/.test(
        target,
      ) ||
        externalInventoryUrl(target) === target)
    )
      await chrome.tabs.create({ url: target });
  })();
});
export { CRAWL_LIMITS };
