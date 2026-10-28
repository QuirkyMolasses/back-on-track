import { currentSyncStatus, resetLocalRetryPause } from './sync';
import type { SyncMode } from './messages';
import {
  importSchema,
  extensionCommandResponseSchema,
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
const primary = document.querySelector<HTMLButtonElement>('#read-dashboard')!;
const primaryLabel = document.querySelector<HTMLElement>('#read-label')!;
const settings = document.querySelector<HTMLDetailsElement>('#settings')!;
let paired = false;
let working = false;
function activeLease(value: unknown) {
  return (
    value !== null &&
    typeof value === 'object' &&
    'until' in value &&
    typeof value.until === 'number' &&
    value.until > Date.now()
  );
}
function renderPrimary() {
  primary.disabled = !paired || working;
  primary.setAttribute('aria-busy', String(working));
  primaryLabel.textContent = working
    ? 'Dashboard wird gelesen …'
    : 'Dashboard lesen & synchronisieren';
}
function renderConnection(token: unknown) {
  paired =
    typeof token === 'string' && /^bot_sync_[A-Za-z0-9_-]{43}$/.test(token);
  document.querySelector('#connection-state')!.textContent = paired
    ? 'Gekoppelt'
    : 'Einrichtung';
  if (!paired) settings.open = true;
  renderPrimary();
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.connectionToken)
    renderConnection(changes.connectionToken.newValue);
  if (changes.syncStatus && typeof changes.syncStatus.newValue === 'string') {
    status.textContent = changes.syncStatus.newValue;
    delete status.dataset.tone;
  }
  if (changes.syncLease) {
    working = activeLease(changes.syncLease.newValue);
    renderPrimary();
  }
});
void chrome.storage.local
  .get(['connectionToken', 'syncLease'])
  .then((state) => {
    working = activeLease(state.syncLease);
    renderConnection(state.connectionToken);
  });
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

async function popupAction(action: () => Promise<void | string>) {
  try {
    delete status.dataset.tone;
    status.textContent = 'Bitte warten …';
    const result = await action();
    const message = result ?? (await currentSyncStatus());
    if (message) status.textContent = message;
  } catch (e) {
    status.dataset.tone = 'error';
    status.textContent =
      e instanceof Error ? e.message : 'Aktion fehlgeschlagen';
  }
}
async function requestSync(mode: SyncMode) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url || new URL(tab.url).origin !== KIT_ORIGIN)
    throw new Error('Öffne dein KIT-ILIAS-Dashboard und melde dich dort an.');
  const nonce = crypto.randomUUID();
  working = true;
  renderPrimary();
  try {
    const response: unknown = await chrome.runtime.sendMessage({
      kind: 'back-on-track/popup-sync',
      version: 2,
      nonce,
      mode,
      tabId: tab.id,
    });
    const result = extensionCommandResponseSchema.parse(response);
    if (result.nonce !== nonce || !result.ok)
      throw new Error(result.error ?? 'Import fehlgeschlagen.');
  } finally {
    working = false;
    renderPrimary();
  }
}
primary.addEventListener('click', () => {
  void popupAction(() => requestSync('dashboard'));
});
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
        'Gekoppelt. Einmalig Kurse unter Import & Backup auswählen; danach genügt der Dashboard-Button.',
    });
    document.querySelector<HTMLInputElement>('#pair-token')!.value = '';
    settings.open = false;
  });
});
for (const [id, mode] of [
  ['discover', 'discovery'],
  ['sync-now', 'sync'],
] as const)
  document.querySelector('#' + id)!.addEventListener('click', () => {
    void popupAction(() => requestSync(mode));
  });
document.querySelector('#allow-auto')!.addEventListener('click', () => {
  void popupAction(async () => {
    if (!(await chrome.permissions.request({ origins: [KIT_ORIGIN + '/*'] })))
      throw new Error('ILIAS-Berechtigung nicht erteilt');
    await chrome.alarms.create('ilias-sync', { periodInMinutes: 60 });
    return 'Berechtigung erteilt. Automatik zusätzlich in der Website aktivieren.';
  });
});
document
  .querySelector('#allow-notifications')!
  .addEventListener('click', () => {
    void popupAction(async () => {
      const allowed = await chrome.permissions.request({
        permissions: ['notifications'],
      });
      return allowed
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
    return 'Verbindung entfernt. Bei Bedarf auch in der Website widerrufen.';
  });
});
document.querySelector('#reset-pause')!.addEventListener('click', () => {
  void popupAction(resetLocalRetryPause);
});
void currentSyncStatus().then((message) => {
  if (message) status.textContent = message;
});
