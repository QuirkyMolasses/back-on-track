import { z } from 'zod';
import {
  integrationSettingsSchema,
  integrationCourseSchema,
  pushMessage,
  safeDiagnostic,
  type NewDocumentEvent,
} from '../../../packages/domain/src/index';
import { KIT_ORIGIN, type IliasLink } from '../../../packages/ilias/src/index';
import {
  CRAWL_LIMITS,
  type CachedPage,
} from '../../../packages/ilias/src/crawl';
import type { SyncMode } from './messages';
type ScanResult = Awaited<ReturnType<NonNullable<Window['__backOnTrackSync']>>>;
declare const __APP_ORIGIN__: string;
const configSchema = z.object({
  settings: integrationSettingsSchema,
  courses: z.array(integrationCourseSchema),
});
async function api(path: string, method = 'GET', body?: unknown) {
  const stored = await chrome.storage.local.get('connectionToken');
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
  if (!response.ok)
    throw new Error(
      raw && typeof raw === 'object' && 'error' in raw
        ? String(raw.error)
        : `Backend HTTP ${response.status}`,
    );
  return raw;
}
let running = false;
const MAX_FAILURE_PAUSE_MS = 5 * 60000;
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
  const reason =
    state.backoffKind === 'server-response'
      ? 'Pause nach ILIAS-Antwort HTTP 429/503.'
      : state.backoffKind === 'scan-failure'
        ? 'Lokale Fehlerpause der Erweiterung.'
        : 'Gespeicherte Pause einer älteren Erweiterung; Ursache unbekannt.';
  const cause =
    typeof state.backoffCause === 'string' && state.backoffCause
      ? ` Letzter Fehler: ${safeDiagnostic(state.backoffCause)}`
      : '';
  return retryMessage(until, reason + cause);
}
export async function currentSyncStatus() {
  const state = await chrome.storage.local.get([
    'syncStatus',
    'backoffUntil',
    'backoffKind',
    'backoffCause',
  ]);
  return (
    activePause(state) ??
    (typeof state.syncStatus === 'string' ? state.syncStatus : null)
  );
}
export async function resetLocalRetryPause() {
  const state = await chrome.storage.local.get([
    'backoffUntil',
    'backoffKind',
    'syncLease',
  ]);
  if (
    state.backoffKind === 'server-response' &&
    Number(state.backoffUntil) > Date.now()
  )
    throw new Error(activePause(state)!);
  if (
    running ||
    (state.syncLease &&
      typeof state.syncLease === 'object' &&
      'until' in state.syncLease &&
      Number(state.syncLease.until) > Date.now())
  )
    throw new Error('Eine Prüfung läuft bereits.');
  await chrome.storage.local.set({
    backoffUntil: 0,
    backoffKind: null,
    backoffCause: null,
    failures: 0,
    syncStatus:
      'Alte/lokale Fehlerpause zurückgesetzt. ILIAS öffnen und erneut prüfen. Der Mindestabstand von einer Minute bleibt bestehen.',
  });
}
export async function runSync(
  mode: SyncMode,
  automatic = false,
  activeTabId?: number,
) {
  if (running) throw new Error('Eine Prüfung läuft bereits.');
  running = true;
  const leaseId = crypto.randomUUID();
  let scanning = false;
  try {
    const stored = await chrome.storage.local.get([
      'syncLease',
      'backoffUntil',
      'backoffKind',
      'backoffCause',
      'lastAttempt',
      'pageCache',
      'cursor',
      'failures',
    ]);
    if (
      stored.syncLease &&
      typeof stored.syncLease === 'object' &&
      'until' in stored.syncLease &&
      Number(stored.syncLease.until) > Date.now()
    )
      throw new Error(
        'Eine Prüfung läuft oder wird nach einem Browserneustart noch gesperrt.',
      );
    const pause = activePause(stored);
    if (pause) throw new Error(pause);
    let config = configSchema.parse(await api('/api/integration'));
    if (
      automatic &&
      (!config.settings.automatic ||
        Date.now() - Number(stored.lastAttempt ?? 0) <
          config.settings.interval_minutes * 60000)
    )
      return;
    if (!automatic && Date.now() - Number(stored.lastAttempt ?? 0) < 60000)
      throw new Error(
        retryMessage(
          Number(stored.lastAttempt) + 60000,
          'Bitte eine Minute zwischen Prüfungen warten.',
        ),
      );
    const permission = await chrome.permissions.contains({
      origins: [`${KIT_ORIGIN}/*`],
    });
    if (automatic && !permission)
      throw new Error(
        'Automatische Prüfung benötigt die optionale ILIAS-Domainberechtigung.',
      );
    const tabs = activeTabId
      ? [await chrome.tabs.get(activeTabId)]
      : await chrome.tabs.query({ url: `${KIT_ORIGIN}/*` });
    const tab = tabs.find(
      (t) => t.id && t.url && new URL(t.url).origin === KIT_ORIGIN,
    );
    if (!tab?.id)
      throw new Error(
        'Keine angemeldete ILIAS-Registerkarte erreichbar. ILIAS öffnen und anmelden.',
      );
    if (
      mode === 'sync' &&
      !config.courses.some((c) => c.selected && c.available)
    )
      throw new Error(
        'Zuerst unter Import & Backup Kurse zur Synchronisation auswählen.',
      );
    await chrome.storage.local.set({
      syncLease: { id: leaseId, until: Date.now() + 5 * 60000 },
      lastAttempt: Date.now(),
      syncStatus: 'ILIAS wird geprüft …',
    });
    scanning = true;
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content-sync.js'],
    });
    const scanPage = async (
      scanMode: 'discovery' | 'sync',
      courses: IliasLink[],
      cache: Record<string, CachedPage>,
    ): Promise<ScanResult> => {
      scanning = true;
      const result = await chrome.scripting.executeScript({
        target: { tabId: tab.id! },
        func: async (
          m: 'discovery' | 'sync',
          selected: IliasLink[],
          cached: Record<string, CachedPage>,
        ) => {
          if (!window.__backOnTrackSync) throw new Error('ILIAS-Adapter fehlt');
          return window.__backOnTrackSync(m, selected, cached);
        },
        args: [scanMode, courses, cache],
      });
      const scan = result[0]?.result;
      if (!scan) throw new Error('ILIAS-Adapter lieferte keine Daten.');
      scanning = false;
      await chrome.storage.local.set({
        pageCache: scan.cache,
        backoffUntil: scan.backoffUntil ?? 0,
        backoffKind: scan.backoffUntil ? 'server-response' : null,
        backoffCause: null,
      });
      return scan;
    };
    let discovery: ScanResult | undefined;
    if (mode === 'dashboard') {
      await chrome.storage.local.set({
        syncStatus: 'Dashboard-Favoriten werden gelesen …',
      });
      discovery = await scanPage(
        'discovery',
        [],
        (stored.pageCache ?? {}) as Record<string, CachedPage>,
      );
      await publishDiscovery(discovery);
      if (
        !discovery.discovery.sourceFound ||
        !discovery.discovery.courses.length
      )
        throw new Error(
          discovery.warnings.join(' ') ||
            'Keine Favoriten-Kurse erkannt. Dashboard mit sichtbaren Favoriten öffnen.',
        );
      if (discovery.backoffUntil)
        throw new Error(
          activePause(
            await chrome.storage.local.get(['backoffUntil', 'backoffKind']),
          )!,
        );
      config = configSchema.parse(await api('/api/integration'));
    }
    const selected = config.courses.filter(
      (c) =>
        c.selected &&
        c.available &&
        (!discovery ||
          discovery.discovery.courses.some(
            (favorite) => favorite.id === c.source_id,
          )),
    );
    if (mode === 'dashboard' && !selected.length)
      throw new Error(
        'Favoriten gelesen. Bitte einmalig unter Import & Backup die gewünschten Favoriten-Kurse auswählen. Danach genügt dieser Button.',
      );
    // Rotate bounded batches; a large course list never becomes one aggressive crawl.
    const cursor = Number(stored.cursor ?? 0) % Math.max(1, selected.length);
    const batchCourses = [
      ...selected.slice(cursor),
      ...selected.slice(0, cursor),
    ].slice(0, automatic ? 3 : 10);
    const links: IliasLink[] = batchCourses.map((c) => ({
      id: c.source_id,
      type: 'crs',
      title: c.title,
      url: c.url,
      uploadedOn: null,
    }));
    if (mode === 'dashboard')
      await chrome.storage.local.set({
        syncStatus: `${discovery!.discovery.courses.length} Favoriten-Kurse erkannt. Materialien werden gelesen …`,
      });
    const scan = await scanPage(
      mode === 'discovery' ? 'discovery' : 'sync',
      links,
      discovery?.cache ??
        ((stored.pageCache ?? {}) as Record<string, CachedPage>),
    );
    const courseResults = scan.batch.courses.filter((c) =>
      links.some((l) => l.id === c.id),
    );
    if (mode !== 'discovery')
      await chrome.storage.local.set({ cursor: cursor + batchCourses.length });
    if (mode === 'discovery') await publishDiscovery(scan);
    else {
      if (!courseResults.length)
        throw new Error(
          `Keine Kursseiten gelesen. ${scan.warnings.join(' ')}`.trim(),
        );
      const applied = z
        .object({
          revision: z.number(),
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
          documents: z.number(),
        })
        .parse(
          await api('/api/integration/sync', 'POST', {
            ...scan.batch,
            courses: courseResults,
          }),
        );
      await desktopNotifications(applied.events);
    }
    const warnings = [...(discovery?.warnings ?? []), ...scan.warnings];
    const materialCount = courseResults.reduce(
      (total, c) => total + c.documents.length,
      0,
    );
    const summary = `${courseResults.length} ${courseResults.length === 1 ? 'Kurs' : 'Kurse'} geprüft · ${materialCount} ${materialCount === 1 ? 'Material' : 'Materialien'} gelesen.`;
    const remaining = selected.length - batchCourses.length;
    await chrome.storage.local.set({
      syncStatus:
        mode === 'discovery'
          ? `${scan.discovery.courses.length} Kurse aus Dashboard-Favoriten erkannt. ${scan.complete ? 'Auswahl in der Website prüfen.' : 'Erkennung unvollständig.'} ${scan.warnings.join(' ')}`.trim()
          : `${summary} ${warnings.length ? `Teilweise geprüft: ${warnings.join(' ')}` : 'In Back on Track gespeichert.'}${remaining > 0 ? ` ${remaining} weitere Kurse folgen beim nächsten Lesen.` : ''}`,
      lastSuccess:
        scan.complete && (!discovery || discovery.complete) ? Date.now() : null,
      failures: 0,
    });
    if (scan.backoffUntil)
      await api('/api/integration/report', 'POST', {
        error: 'ILIAS begrenzt Anfragen. Erweiterung pausiert.',
      });
  } catch (e) {
    const message = safeDiagnostic(e);
    if (!scanning) {
      // Waiting, missing permissions/tabs and backend errors are not failed
      // ILIAS requests. In particular, retries during a pause must not extend it.
      await chrome.storage.local.set({ syncStatus: message });
      throw new Error(message);
    }
    const state = await chrome.storage.local.get(['failures', 'backoffUntil']);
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
    await chrome.storage.local.set({
      syncStatus: status,
      failures,
      backoffUntil,
      backoffKind: 'scan-failure',
      backoffCause: message,
    });
    if (automatic)
      await api('/api/integration/report', 'POST', { error: message }).catch(
        () => {},
      );
    throw new Error(status);
  } finally {
    const current = await chrome.storage.local.get('syncLease');
    const lease = z.object({ id: z.string() }).safeParse(current.syncLease);
    if (lease.success && lease.data.id === leaseId)
      await chrome.storage.local.remove('syncLease');
    running = false;
  }
}
async function publishDiscovery(scan: ScanResult) {
  await api('/api/integration/discovery', 'POST', {
    coverage: scan.discovery.coverage,
    scope: scan.discovery.scope,
    complete: scan.complete,
    courses: scan.discovery.courses.map((c) => ({
      id: c.id,
      title: c.title,
      url: c.url,
    })),
  });
}
export async function desktopNotifications(
  events: (NewDocumentEvent & { previews: boolean })[],
) {
  if (!(await chrome.permissions.contains({ permissions: ['notifications'] })))
    return;
  const stored = await chrome.storage.local.get('desktopSeen');
  const seen = z
    .record(z.string(), z.object({ url: z.string(), at: z.number() }))
    .catch({})
    .parse(stored.desktopSeen);
  for (const event of events) {
    if (seen[event.id]) continue;
    seen[event.id] = { url: event.url, at: Date.now() };
    await chrome.storage.local.set({ desktopSeen: seen });
    const payload = pushMessage(event, event.previews);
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
  await chrome.storage.local.set({ desktopSeen: retained });
}
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'ilias-sync') void runSync('sync', true).catch(() => {});
});
chrome.runtime.onInstalled.addListener(() => {
  void chrome.alarms.create('ilias-sync', { periodInMinutes: 60 });
});
chrome.runtime.onStartup.addListener(() => {
  void chrome.alarms.create('ilias-sync', { periodInMinutes: 60 });
});
chrome.notifications?.onClicked.addListener((id) => {
  void (async () => {
    if (!id.startsWith('bot:')) return;
    const stored = await chrome.storage.local.get('desktopSeen');
    const entries = z
      .record(z.string(), z.object({ url: z.string(), at: z.number() }))
      .catch({})
      .parse(stored.desktopSeen);
    const target = entries[id.slice(4)]?.url;
    if (
      target &&
      /^https:\/\/ilias\.studium\.kit\.edu\/goto\.php\/[a-z]+\/\d+$/.test(
        target,
      )
    )
      await chrome.tabs.create({ url: target });
  })();
});
export { CRAWL_LIMITS };
