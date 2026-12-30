import { AUTOMATIC_CHECKS_PAUSED } from './automatic-checks';
import { importerStorage } from './private-storage';
import { popupControlResponseSchema, type SyncMode } from './messages';
import {
  extensionCommandResponseSchema,
  externalInventoryUrl,
} from '../../../packages/domain/src/index';
import { KIT_ORIGIN } from '../../../packages/ilias/src/index';
import { z } from 'zod';
import { aiServices, allowAiService, forgetAiServices } from './ai-access';
import { webSearchAllowed } from './web-search';
import { ILIAS_FEATURES, iliasEnabled } from './features';
import { appPattern, pairWithToken } from './pairing';
import { PAIR_PARAMETER } from '../../../packages/domain/src/extension-pairing';
import { WEB_SEARCH_ORIGINS } from '../../../packages/domain/src/web-search';
import {
  localAIControlResponseSchema,
  modelCatalogSchema,
  modelInventorySchema,
  type LocalAIRuntime,
} from './local-ai-protocol';
declare const __APP_ORIGIN__: string;
const status = document.querySelector<HTMLElement>('#status')!;
const primary = document.querySelector<HTMLButtonElement>('#read-dashboard')!;
const fileButton = document.querySelector<HTMLButtonElement>('#check-files')!;
const fileStatus = document.querySelector<HTMLElement>('#file-status')!;
let currentOperation: 'sync' | 'files' | null = null;
const primaryLabel = document.querySelector<HTMLElement>('#read-label')!;
let paired = false;
let working = false;
let requestPending = false;
let lastWorkerMessage: string | null | undefined;
let dailyEnabled = false;
let externalOrigins: string[] = [];
async function refreshExternalAccess() {
  const stored = await importerStorage.get([
    'externalAccessNeeded',
    'connectionAccount',
  ]);
  const needed = z
    .object({ accountId: z.string(), origins: z.array(z.string()).max(100) })
    .safeParse(stored.externalAccessNeeded);
  const origins =
    needed.success && needed.data.accountId === stored.connectionAccount
      ? needed.data.origins.filter(
          (origin) => externalInventoryUrl(origin + '/') === origin + '/',
        )
      : [];
  const missing = (
    await Promise.all(
      origins.map(async (origin) =>
        (await chrome.permissions.contains({ origins: [origin + '/*'] }))
          ? null
          : origin,
      ),
    )
  ).filter((origin) => origin !== null);
  const declared = chrome.runtime.getManifest().optional_host_permissions ?? [];
  externalOrigins = missing.filter((origin) =>
    declared.includes(origin + '/*'),
  );
  const list = document.querySelector('#external-sites')!;
  list.replaceChildren(
    ...missing.map((origin) => {
      const item = document.createElement('li');
      item.textContent =
        origin +
        (externalOrigins.includes(origin)
          ? ''
          : ' · Für diese Website fehlt die Freigabe in dieser Erweiterungsversion.');
      return item;
    }),
  );
  document.querySelector<HTMLElement>('#external-access')!.hidden =
    !missing.length;
  document.querySelector<HTMLButtonElement>('#allow-external')!.disabled =
    !externalOrigins.length;
}
document.querySelector('#allow-external')!.addEventListener('click', () => {
  // Only the concrete, previously observed course origins are ever requested.
  const origins = externalOrigins.map((origin) => origin + '/*');
  if (!origins.length) return;
  const grant = chrome.permissions.request({ origins });
  void popupAction(async () => {
    if (!(await grant))
      throw new Error(
        'Website-Zugriff nicht erteilt. Die offenen Links bleiben in Details sichtbar.',
      );
    await refreshExternalAccess();
    return 'Website-Zugriff erteilt. Dateiprüfung erneut starten, um die offenen Links zu lesen.';
  });
});
async function refreshWebSearch() {
  const allowed = await webSearchAllowed();
  document.querySelector('#web-search-state')!.textContent = allowed
    ? 'Websuche ist erlaubt. Schalte sie im Assistenten mit „Web“ für eine Frage ein.'
    : 'Der Assistent kann über diese Erweiterung im Web suchen: Sie fragt DuckDuckGo und liest die ersten Treffer, ohne deine Cookies und Anmeldungen.';
  document.querySelector<HTMLButtonElement>('#allow-web-search')!.hidden =
    allowed;
  markStep('#step-web', allowed);
}
function markStep(selector: string, done: boolean) {
  const step = document.querySelector<HTMLElement>(selector)!;
  step.dataset.done = String(done);
}
document.querySelector('#allow-web-search')!.addEventListener('click', () => {
  // Requested from the click itself: Chrome asks the user to confirm.
  const grant = chrome.permissions.request({ origins: WEB_SEARCH_ORIGINS });
  void popupAction(async () => {
    if (!(await grant)) throw new Error('Websuche wurde nicht erlaubt.');
    await refreshWebSearch();
    return 'Websuche erlaubt.';
  });
});
void refreshWebSearch();
let asked: string | null = null;
async function refreshAiServices() {
  const services = await aiServices();
  // What the button allows is exactly what stands above it.
  asked = services.asked;
  document.querySelector('#ai-service-asked')!.textContent = asked;
  document.querySelector<HTMLElement>('#ai-service')!.hidden = !asked;
  document.querySelector('#ai-services-allowed')!.textContent =
    services.allowed.join(', ');
  document.querySelector<HTMLElement>('#ai-services')!.hidden =
    !services.allowed.length;
}
document.querySelector('#allow-ai-service')!.addEventListener('click', () => {
  const origin = asked;
  if (!origin) return;
  void popupAction(async () => {
    await allowAiService(origin);
    await refreshAiServices();
    return 'KI-Dienst erlaubt. Stelle deine Frage noch einmal.';
  });
});
document.querySelector('#forget-ai-services')!.addEventListener('click', () => {
  void popupAction(async () => {
    await forgetAiServices();
    await refreshAiServices();
    return 'Freigaben entfernt.';
  });
});
void refreshAiServices();
let iliasOn = false;
const iliasSwitch = document.querySelector<HTMLInputElement>('#ilias-enabled')!;
function renderIlias(on: boolean) {
  iliasOn = on;
  iliasSwitch.checked = on;
  document.querySelector<HTMLElement>('#ilias')!.hidden = !on;
}
void iliasEnabled().then(renderIlias);
iliasSwitch.addEventListener('change', () => {
  const on = iliasSwitch.checked;
  void popupAction(async () => {
    await chrome.storage.local.set({ [ILIAS_FEATURES]: on });
    renderIlias(on);
    return on
      ? 'ILIAS-Funktionen eingeschaltet.'
      : 'ILIAS-Funktionen ausgeschaltet.';
  });
});
function renderPrimary() {
  const busy = working || requestPending;
  primary.disabled = busy;
  fileButton.disabled = busy;
  fileButton.setAttribute(
    'aria-busy',
    String(busy && currentOperation === 'files'),
  );
  primary.setAttribute('aria-busy', String(busy));
  primaryLabel.textContent = busy
    ? currentOperation === 'files'
      ? 'Dateiprüfung läuft …'
      : 'Synchronisation läuft …'
    : paired
      ? 'Dashboard lesen & synchronisieren'
      : 'Erweiterung verbinden';
}
function renderConnection(token: unknown) {
  paired =
    typeof token === 'string' && /^bot_sync_[A-Za-z0-9_-]{43}$/.test(token);
  document.querySelector('#connection-state')!.textContent = paired
    ? 'Verbunden'
    : 'Einrichtung';
  markStep('#step-connect', paired);
  document.querySelector('#connect-state')!.textContent = paired
    ? 'Verbunden. Die Website kann diese Erweiterung jetzt nutzen.'
    : 'Öffnet Back on Track. Dort bestätigst du die Verbindung mit einem Klick.';
  document.querySelector<HTMLElement>('#connect')!.hidden = paired;
  document.querySelector<HTMLElement>('#manual-pair')!.hidden = paired;
  document.querySelector<HTMLElement>('#disconnect')!.hidden = !paired;
  renderPrimary();
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.externalAccessNeeded || changes.connectionAccount)
    void refreshExternalAccess();
  if (changes.connectionToken)
    renderConnection(changes.connectionToken.newValue);
  if (
    paired &&
    iliasOn &&
    changes.syncStatus &&
    typeof changes.syncStatus.newValue === 'string'
  ) {
    status.textContent = changes.syncStatus.newValue;
    lastWorkerMessage = changes.syncStatus.newValue;
    delete status.dataset.tone;
  }
  if (changes.syncLease) void refreshState();
});
void importerStorage.get('connectionToken').then((state) => {
  renderConnection(state.connectionToken);
  void refreshExternalAccess();
  void refreshState();
});
document.querySelector<HTMLElement>('#extension-id')!.textContent =
  chrome.runtime.id;
document.querySelector<HTMLAnchorElement>('#app')!.href = __APP_ORIGIN__;
async function popupAction(action: () => Promise<void | string>) {
  try {
    delete status.dataset.tone;
    status.textContent = 'Bitte warten …';
    const result = await action();
    if (result) status.textContent = result;
    else await refreshState();
  } catch (e) {
    status.dataset.tone = 'error';
    status.textContent =
      e instanceof Error ? e.message : 'Aktion fehlgeschlagen';
  }
}
async function requestSync(mode: SyncMode) {
  if (!paired) throw new Error('Zuerst oben mit deinem Konto verbinden.');
  if (!(await chrome.permissions.request({ origins: [KIT_ORIGIN + '/*'] })))
    throw new Error(
      'Erlaube den Zugriff auf KIT ILIAS, damit die Erweiterung deine Kurse lesen kann.',
    );
  const nonce = crypto.randomUUID();
  requestPending = true;
  renderPrimary();
  try {
    const response: unknown = await chrome.runtime.sendMessage({
      kind: 'back-on-track/popup-sync',
      version: 2,
      nonce,
      mode,
    });
    const result = extensionCommandResponseSchema.parse(response);
    if (result.nonce !== nonce || !result.ok)
      throw new Error(result.error ?? 'Import fehlgeschlagen.');
  } finally {
    requestPending = false;
    await refreshState();
    renderPrimary();
  }
}
fileButton.addEventListener('click', () => {
  void popupAction(async () => {
    if (!paired) throw new Error('Erweiterung zuerst verbinden.');
    if (!(await chrome.permissions.request({ origins: [KIT_ORIGIN + '/*'] })))
      throw new Error('ILIAS-Berechtigung nicht erteilt.');
    requestPending = true;
    currentOperation = 'files';
    renderPrimary();
    try {
      await controlAction('check-files');
    } finally {
      requestPending = false;
      await refreshState();
    }
  });
});
primary.addEventListener('click', () => {
  void popupAction(() => requestSync('dashboard'));
});
document.querySelector('#connect')!.addEventListener('click', () => {
  // Asked from the click itself: Chrome confirms access to the website.
  const grant = chrome.permissions.request({ origins: [appPattern()] });
  void popupAction(async () => {
    if (!(await grant))
      throw new Error(
        'Ohne Zugriff auf die Website kann die Erweiterung nicht verbunden werden.',
      );
    const url = new URL(__APP_ORIGIN__);
    url.searchParams.set(PAIR_PARAMETER, chrome.runtime.id);
    url.hash = 'settings';
    await chrome.tabs.create({ url: url.href });
    return 'Back on Track ist geöffnet. Melde dich an und klicke dort auf „Diesen Browser verbinden“.';
  });
});
document.querySelector('#pair')!.addEventListener('click', () => {
  const grant = chrome.permissions.request({ origins: [appPattern()] });
  void popupAction(async () => {
    if (!(await grant)) throw new Error('Website-Berechtigung nicht erteilt');
    await pairWithToken(
      document.querySelector<HTMLInputElement>('#pair-token')!.value.trim(),
    );
    document.querySelector<HTMLInputElement>('#pair-token')!.value = '';
    return 'Verbunden.';
  });
});
document.querySelector('#allow-auto')!.addEventListener('click', () => {
  const enable = !dailyEnabled;
  void popupAction(async () => {
    if (
      enable &&
      !(await chrome.permissions.request({ origins: [KIT_ORIGIN + '/*'] }))
    )
      throw new Error('ILIAS-Berechtigung nicht erteilt');
    await controlAction(enable ? 'enable-daily' : 'disable-daily');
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
    await localAIControl('configure', { enabled: false, modelId: null }).catch(
      () => {},
    );
    await importerStorage.remove([
      'connectionToken',
      'connectionAccount',
      'pageCache',
      'desktopSeen',
      'dailySyncEnabled',
      'lastAutomaticSuccess',
      'lastFileCheckSuccess',
      'fileCheckStatus',
      'fileCheckWork',
      'fileCheckUploads',
      'externalAccessNeeded',
      'localAISettings',
      'localAIStatus',
      'localAIQueue',
      'localAICache',
      'localAISourceCache',
    ]);
    await forgetAiServices();
    await refreshAiServices();
    await chrome.alarms.clear('ilias-sync');
    await chrome.alarms.clear('ilias-files');
    await chrome.alarms.clear('ilias-upload');
    return 'Verbindung entfernt. In Back on Track unter Einstellungen kannst du sie auch widerrufen.';
  });
});
async function controlAction(
  action:
    'status' | 'reset-pause' | 'enable-daily' | 'disable-daily' | 'check-files',
) {
  const nonce = crypto.randomUUID();
  const response = popupControlResponseSchema.parse(
    await chrome.runtime.sendMessage({
      kind: 'back-on-track/popup-control',
      version: 2,
      nonce,
      action,
    }),
  );
  if (response.nonce !== nonce || !response.ok)
    throw new Error(response.error ?? 'Erweiterung erneut öffnen.');
  working = response.running ?? false;
  currentOperation = response.operation ?? null;
  if (response.fileStatus) fileStatus.textContent = response.fileStatus;
  else if (response.lastFileCheckSuccess)
    fileStatus.textContent =
      'Letzte Dateiprüfung: ' +
      new Date(response.lastFileCheckSuccess).toLocaleString('de-DE');
  dailyEnabled = (response.automatic ?? false) && !AUTOMATIC_CHECKS_PAUSED;
  const allowAuto = document.querySelector<HTMLButtonElement>('#allow-auto')!;
  allowAuto.disabled = AUTOMATIC_CHECKS_PAUSED;
  allowAuto.textContent = AUTOMATIC_CHECKS_PAUSED
    ? 'Automatische Prüfung pausiert'
    : dailyEnabled
      ? 'Tägliche Dateiprüfung deaktivieren'
      : 'Tägliche Dateiprüfung aktivieren';
  renderPrimary();
  if (
    paired &&
    iliasOn &&
    response.message &&
    (response.message !== lastWorkerMessage || action !== 'status')
  )
    status.textContent = response.message;
  lastWorkerMessage = response.message;
}
async function refreshState() {
  try {
    await controlAction('status');
  } catch (e) {
    working = false;
    renderPrimary();
    status.textContent =
      e instanceof Error ? e.message : 'Erweiterung erneut öffnen.';
  }
}
// Ask the worker about live work; a stored marker can outlive an interrupted run.
setInterval(() => void refreshState(), 2000);

const aiModel = document.querySelector<HTMLSelectElement>('#local-ai-model')!;
const aiEnabled =
  document.querySelector<HTMLInputElement>('#local-ai-enabled')!;
const aiStatus = document.querySelector<HTMLElement>('#local-ai-status')!;
const aiSelected = document.querySelector<HTMLElement>('#local-ai-selected')!;
const aiCurrent = document.querySelector<HTMLElement>('#local-ai-current')!;
const aiDownload = document.querySelector<HTMLElement>('#local-ai-download')!;
const aiDownloadLabel = document.querySelector<HTMLElement>(
  '#local-ai-download-label',
)!;
const aiDownloadProgress = document.querySelector<HTMLProgressElement>(
  '#local-ai-download-progress',
)!;
const aiDownloaded = document.querySelector<HTMLUListElement>(
  '#local-ai-downloaded',
)!;
const aiCacheStatus = document.querySelector<HTMLElement>(
  '#local-ai-cache-status',
)!;
const cacheWorker = new Worker(
  chrome.runtime.getURL('local-ai-cache-worker.js'),
);
let cachedModelIds = new Set<string>();
let lastAIPhase: LocalAIRuntime['phase'] = 'idle';
let aiStatusPending = false;
let lastAIMessage: string | undefined;
cacheWorker.onmessage = (event: MessageEvent<unknown>) => {
  const inventory = modelInventorySchema.safeParse(event.data);
  if (!inventory.success || inventory.data.error) {
    aiCacheStatus.textContent = 'Modelldownloads konnten nicht geprüft werden.';
    return;
  }
  cachedModelIds = new Set(inventory.data.cachedModelIds);
  aiCacheStatus.textContent = cachedModelIds.size
    ? cachedModelIds.size +
      (cachedModelIds.size === 1
        ? ' Modell gespeichert.'
        : ' Modelle gespeichert.')
    : 'Noch kein Modell vollständig heruntergeladen.';
  aiDownloaded.replaceChildren(
    ...[...cachedModelIds].sort().map((id) => {
      const item = document.createElement('li');
      item.textContent = id;
      return item;
    }),
  );
  for (const option of aiModel.options) {
    if (!option.value) continue;
    const label = option.dataset.label ?? option.textContent ?? option.value;
    option.dataset.label = label;
    option.textContent =
      label + (cachedModelIds.has(option.value) ? ' · heruntergeladen' : '');
  }
};
cacheWorker.onerror = () => {
  aiCacheStatus.textContent = 'Modelldownloads konnten nicht geprüft werden.';
};
cacheWorker.postMessage(null);
document
  .querySelector('#local-ai-cache-refresh')!
  .addEventListener('click', () => {
    aiCacheStatus.textContent = 'Modelldownloads werden geprüft …';
    cacheWorker.postMessage(null);
  });
setInterval(() => cacheWorker.postMessage(null), 15000);
function renderModelRuntime(runtime: LocalAIRuntime) {
  const labels = {
    idle: 'Kein Modell aktiv',
    downloading: 'Wird heruntergeladen',
    loading: 'Wird in den Grafikspeicher geladen',
    ready: 'Geladen · wartet auf den nächsten Schritt',
    classifying: 'Läuft · ordnet Materialien zu',
    discovering: 'Läuft · sucht Materialquellen',
  };
  aiCurrent.textContent = runtime.modelId
    ? runtime.modelId + ' · ' + labels[runtime.phase]
    : labels.idle;
  aiCurrent.dataset.active = String(runtime.phase !== 'idle');
  aiDownload.hidden = !['downloading', 'loading'].includes(runtime.phase);
  if (!aiDownload.hidden) {
    aiDownloadLabel.textContent =
      (runtime.phase === 'downloading'
        ? 'Download'
        : 'Vorbereitung auf diesem Gerät') +
      (runtime.progress === null
        ? ' …'
        : ' · ' + Math.round(runtime.progress * 100) + ' %');
    if (runtime.progress === null) aiDownloadProgress.removeAttribute('value');
    else aiDownloadProgress.value = runtime.progress;
  }
  if (runtime.phase !== lastAIPhase) cacheWorker.postMessage(null);
  lastAIPhase = runtime.phase;
}
let aiDirty = false;
aiModel.addEventListener('change', () => {
  aiDirty = true;
});
aiEnabled.addEventListener('change', () => {
  aiDirty = true;
});
async function localAIControl(
  action: 'status' | 'configure' | 'probe' | 'retry',
  settings?: { enabled: boolean; modelId: string | null },
) {
  const nonce = crypto.randomUUID();
  const result = localAIControlResponseSchema.parse(
    await chrome.runtime.sendMessage({
      kind: 'back-on-track/local-ai-control',
      version: 1,
      nonce,
      action,
      ...(settings ? { settings } : {}),
    }),
  );
  if (result.nonce !== nonce || !result.ok)
    throw new Error(result.error ?? 'Lokale KI nicht verfügbar.');
  if (!aiDirty && result.settings) {
    aiModel.value = result.settings.modelId ?? '';
    aiEnabled.checked = result.settings.enabled;
  }
  if (result.settings)
    aiSelected.textContent = result.settings.modelId
      ? result.settings.modelId +
        (result.settings.enabled ? '' : ' · deaktiviert')
      : 'Kein Modell';
  if (result.runtime) renderModelRuntime(result.runtime);
  const message =
    (result.message ?? '') +
    (result.pending ? ' ' + result.pending + ' Einträge vorgemerkt.' : '');
  if (action !== 'status' || message !== lastAIMessage)
    aiStatus.textContent = message;
  // Preserve device-probe feedback and input errors during background polling.
  if (action !== 'probe') lastAIMessage = message;
}
async function aiAction(action: 'configure' | 'probe' | 'retry') {
  const buttons = ['#local-ai-save', '#local-ai-probe', '#local-ai-retry'].map(
    (id) => document.querySelector<HTMLButtonElement>(id)!,
  );
  buttons.forEach((button) => {
    button.disabled = true;
  });
  aiStatus.textContent = 'Bitte warten …';
  try {
    const settings = {
      enabled: aiEnabled.checked,
      modelId: aiModel.value || null,
    };
    if (action === 'configure' && settings.enabled && !settings.modelId)
      throw new Error(
        'Bitte zuerst ein Modell auswählen. Ohne Auswahl bleibt die normale Synchronisation aktiv.',
      );
    await localAIControl(action, action === 'configure' ? settings : undefined);
    if (action === 'configure') {
      aiDirty = false;
      await localAIControl('status');
    }
  } catch (error) {
    aiStatus.textContent =
      error instanceof Error ? error.message : 'Lokale KI nicht verfügbar.';
  } finally {
    buttons.forEach((button) => {
      button.disabled = false;
    });
  }
}
document
  .querySelector('#local-ai-form')!
  .addEventListener('submit', (event) => {
    event.preventDefault();
    void aiAction('configure');
  });
document.querySelector('#local-ai-probe')!.addEventListener('click', () => {
  void aiAction('probe');
});
document.querySelector('#local-ai-retry')!.addEventListener('click', () => {
  void aiAction('retry');
});
void (async () => {
  const catalog = modelCatalogSchema.parse(
    await (await fetch(chrome.runtime.getURL('local-ai-models.json'))).json(),
  );
  for (const model of catalog.sort(
    (a, b) => (a.memoryMB ?? Infinity) - (b.memoryMB ?? Infinity),
  )) {
    const option = document.createElement('option');
    option.value = model.id;
    option.textContent =
      model.id +
      (model.memoryMB
        ? ' · ca. ' + (model.memoryMB / 1024).toFixed(1) + ' GB Grafikspeicher'
        : '');
    option.dataset.label = option.textContent;
    if (cachedModelIds.has(model.id))
      option.textContent += ' · heruntergeladen';
    aiModel.append(option);
  }
  await localAIControl('status');
})().catch(() => {
  aiStatus.textContent =
    'Modellliste nicht verfügbar. Erweiterung neu laden. Normale Synchronisation bleibt verfügbar.';
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.localAIStatus || changes.localAISettings))
    void refreshAIState();
});
async function refreshAIState() {
  if (aiStatusPending) return;
  aiStatusPending = true;
  try {
    await localAIControl('status');
  } catch {
    aiCurrent.textContent = 'Modellstatus momentan nicht verfügbar.';
    aiDownload.hidden = true;
  } finally {
    aiStatusPending = false;
  }
}
setInterval(() => void refreshAIState(), 2000);
