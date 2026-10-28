import { runSync, currentSyncStatus, resetLocalRetryPause } from './sync';
import {
  importSchema,
  type ImportPayload,
} from '../../../packages/domain/src/index';
import {
  KIT_ORIGIN,
  snapshotsToImport,
  type PageSnapshot,
} from '../../../packages/ilias/src/index';
declare const __APP_ORIGIN__: string;
const status = document.querySelector<HTMLElement>('#status')!;
const scan = document.querySelector<HTMLButtonElement>('#scan')!;
const download = document.querySelector<HTMLButtonElement>('#download')!;
document.querySelector<HTMLElement>('#extension-id')!.textContent =
  chrome.runtime.id;
document.querySelector<HTMLAnchorElement>('#app')!.href = __APP_ORIGIN__;
let payload: ImportPayload | null = null;
void chrome.storage.local.get('pending').then(({ pending }) => {
  const p = importSchema.safeParse(pending);
  if (p.success) {
    payload = p.data;
    download.disabled = false;
  }
});
scan.addEventListener('click', () => {
  void (async () => {
    scan.disabled = true;
    status.textContent = 'ILIAS wird gelesen …';
    try {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      if (!tab?.id || !tab.url || new URL(tab.url).origin !== KIT_ORIGIN)
        throw new Error(
          'Öffne zuerst eine KIT-ILIAS-Kursseite und melde dich dort an.',
        );
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content.js'],
      });
      const nested =
        document.querySelector<HTMLInputElement>('#nested')!.checked;
      const result = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: async (deep: boolean) => {
          if (!window.__backOnTrackExtract) throw new Error('Adapter fehlt');
          return window.__backOnTrackExtract(deep);
        },
        args: [nested],
      });
      const pages = result[0]?.result as PageSnapshot[] | undefined;
      if (!pages?.length) throw new Error('Seite konnte nicht gelesen werden.');
      payload = snapshotsToImport(pages, new Date().toISOString());
      await chrome.storage.local.set({ pending: payload });
      download.disabled = false;
      status.textContent = `${payload.courses.length} Kurszuordnungen, ${payload.courses.reduce((n, c) => n + c.items.length, 0)} Materialien. In Back on Track prüfen und freigeben. ${payload.diagnostics.join(' ')}`;
    } catch (e) {
      status.textContent =
        e instanceof Error ? e.message : 'Import fehlgeschlagen';
    } finally {
      scan.disabled = false;
    }
  })();
});
download.addEventListener('click', () => {
  if (!payload) return;
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = 'back-on-track-ilias.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
document.querySelector('#clear')!.addEventListener('click', () => {
  void chrome.storage.local.remove('pending');
  payload = null;
  download.disabled = true;
  status.textContent = 'Lokale Importdaten gelöscht.';
});

async function popupAction(action: () => Promise<void>) {
  try {
    status.textContent = 'Bitte warten …';
    await action();
    const message = await currentSyncStatus();
    if (message) status.textContent = message;
  } catch (e) {
    status.textContent =
      e instanceof Error ? e.message : 'Aktion fehlgeschlagen';
  }
}
const appPattern =
  new URL(__APP_ORIGIN__).protocol +
  '//' +
  new URL(__APP_ORIGIN__).hostname +
  '/*';
document.querySelector('#pair')!.addEventListener('click', () => {
  void popupAction(async () => {
    const token = document
      .querySelector<HTMLInputElement>('#pair-token')!
      .value.trim();
    if (!/^bot_sync_[A-Za-z0-9_-]{43}$/.test(token))
      throw new Error('Ungültiger Verbindungscode');
    if (!(await chrome.permissions.request({ origins: [appPattern] })))
      throw new Error('Website-Berechtigung nicht erteilt');
    await chrome.storage.local.set({
      connectionToken: token,
      syncStatus:
        'Verbunden. Favoriten-Kurse entdecken und in der Website auswählen.',
    });
    document.querySelector<HTMLInputElement>('#pair-token')!.value = '';
  });
});
for (const [id, mode] of [
  ['discover', 'discovery'],
  ['sync-now', 'sync'],
] as const)
  document.querySelector('#' + id)!.addEventListener('click', () => {
    void popupAction(async () => {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      await runSync(mode, false, tab?.id);
    });
  });
document.querySelector('#allow-auto')!.addEventListener('click', () => {
  void popupAction(async () => {
    if (!(await chrome.permissions.request({ origins: [KIT_ORIGIN + '/*'] })))
      throw new Error('ILIAS-Berechtigung nicht erteilt');
    await chrome.alarms.create('ilias-sync', { periodInMinutes: 60 });
    status.textContent =
      'Berechtigung erteilt. Automatik zusätzlich in der Website aktivieren.';
  });
});
document
  .querySelector('#allow-notifications')!
  .addEventListener('click', () => {
    void popupAction(async () => {
      const allowed = await chrome.permissions.request({
        permissions: ['notifications'],
      });
      status.textContent = allowed
        ? 'Desktop-Berechtigung erteilt. Benachrichtigungen in der Website aktivieren.'
        : 'Berechtigung nicht erteilt.';
    });
  });
document.querySelector('#disconnect')!.addEventListener('click', () => {
  void popupAction(async () => {
    await chrome.storage.local.remove([
      'connectionToken',
      'pageCache',
      'desktopSeen',
    ]);
    await chrome.alarms.clear('ilias-sync');
    status.textContent =
      'Verbindung entfernt. Bei Bedarf auch in der Website widerrufen.';
  });
});
document.querySelector('#reset-pause')!.addEventListener('click', () => {
  void popupAction(resetLocalRetryPause);
});
void currentSyncStatus().then((message) => {
  if (message) status.textContent = message;
});
