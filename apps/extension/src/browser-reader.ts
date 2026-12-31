import {
  KIT_ORIGIN,
  KIT_DASHBOARD_URL,
  type IliasLink,
  type PageSnapshot,
} from '../../../packages/ilias/src/index';
import {
  crawlPages,
  discoveredCourses,
  snapshotsToBatch,
  PageReadError,
  type CachedPage,
} from '../../../packages/ilias/src/crawl';
import {
  safeDiagnostic,
  externalInventoryUrl,
} from '../../../packages/domain/src/index';
import {
  createSourceDiscovery,
  type SourceDiscoverer,
} from './source-discovery';

const HELPER_KEY = 'syncHelperTabId';
const LOGIN_MESSAGE =
  'ILIAS-Anmeldung erforderlich. ILIAS öffnen, anmelden und danach erneut synchronisieren.';
const LOAD_TIMEOUT_MS = 30000;

function readableAddress(raw: string, inventory = false) {
  const url = new URL(raw);
  if (inventory && externalInventoryUrl(raw) === raw) return true;
  if (url.origin !== KIT_ORIGIN || url.username || url.password) return false;
  if (/^\/goto\.php\/(crs|fold|sess|grp|exc)\/\d+\/?$/.test(url.pathname))
    return true;
  if (inventory && /^\/goto\.php\/(lm|htlm|webr)\/\d+\/?$/.test(url.pathname))
    return true;
  return (
    url.pathname === '/ilias.php' &&
    !/logout|login|sendfile|download|delete|remove|leave|enrol|subscribe|join|save|create|edit/i.test(
      [...url.searchParams.entries()]
        .filter(([key]) => /^(cmd|cmdClass|baseClass)$/i.test(key))
        .map(([, value]) => value)
        .join(' '),
    )
  );
}

export function createBrowserReader(
  sourceTabId?: number,
  discoverer?: SourceDiscoverer,
  onExternalAccessNeeded?: (origin: string) => Promise<void>,
) {
  let tabId: number | undefined;
  let lastStatus: { code: number; retryAfter?: string } | undefined;
  let networkError: string | undefined;
  let closed = false;
  let redirectTarget: string | undefined;
  const headers = (
    details: chrome.webRequest.OnHeadersReceivedDetails,
  ): undefined => {
    if (details.tabId !== tabId) return;
    lastStatus = {
      code: details.statusCode,
      retryAfter: details.responseHeaders?.find(
        (h) => h.name.toLowerCase() === 'retry-after',
      )?.value,
    };
    const location = details.responseHeaders?.find(
      (header) => header.name.toLowerCase() === 'location',
    )?.value;
    if (location) {
      try {
        redirectTarget =
          externalInventoryUrl(new URL(location, details.url).href) ??
          undefined;
      } catch {
        /* Ignore invalid redirect metadata. */
      }
    }
  };
  const failed = (details: chrome.webRequest.OnErrorOccurredDetails) => {
    if (details.tabId === tabId && details.error !== 'net::ERR_ABORTED')
      networkError = details.error;
  };

  async function helperTab() {
    if (closed)
      throw new PageReadError(
        'Synchronisation beendet. Bitte erneut starten.',
        null,
        true,
      );
    if (tabId !== undefined) return tabId;
    // Session storage survives worker restarts, but not browser restarts, so a
    // recycled tab ID from a previous browser session cannot close a user tab.
    const previous = await chrome.storage.session.get(HELPER_KEY);
    if (typeof previous[HELPER_KEY] === 'number')
      await chrome.tabs.remove(previous[HELPER_KEY]).catch(() => {});
    await chrome.storage.session.remove(HELPER_KEY);
    const source =
      sourceTabId === undefined
        ? null
        : await chrome.tabs.get(sourceTabId).catch(() => null);
    const tab = await chrome.tabs.create({
      url: 'about:blank',
      active: false,
      ...(source ? { windowId: source.windowId } : {}),
    });
    if (tab.id === undefined)
      throw new PageReadError(
        'Der ILIAS-Hilfstab konnte nicht geöffnet werden. Browser öffnen und erneut versuchen.',
      );
    tabId = tab.id;
    await chrome.storage.session.set({ [HELPER_KEY]: tabId });
    const filter: chrome.webRequest.RequestFilter = {
      tabId,
      urls: [KIT_ORIGIN + '/*'],
      types: ['main_frame'],
    };
    chrome.webRequest.onHeadersReceived.addListener(headers, filter, [
      'responseHeaders',
    ]);
    chrome.webRequest.onErrorOccurred.addListener(failed, filter);
    return tabId;
  }

  async function navigate(id: number, url: string, timeout = LOAD_TIMEOUT_MS) {
    // Observe only this helper tab and the exact permitted origin being opened.
    chrome.webRequest.onHeadersReceived.removeListener(headers);
    chrome.webRequest.onErrorOccurred.removeListener(failed);
    const filter: chrome.webRequest.RequestFilter = {
      tabId: id,
      urls: [new URL(url).origin + '/*'],
      types: ['main_frame'],
    };
    chrome.webRequest.onHeadersReceived.addListener(headers, filter, [
      'responseHeaders',
    ]);
    chrome.webRequest.onErrorOccurred.addListener(failed, filter);
    lastStatus = undefined;
    networkError = undefined;
    redirectTarget = undefined;
    return new Promise<chrome.tabs.Tab>((resolve, reject) => {
      let started = false;
      const cleanup = () => {
        clearTimeout(timer);
        clearInterval(keepAlive);
        chrome.tabs.onUpdated.removeListener(updated);
        chrome.tabs.onRemoved.removeListener(removed);
      };
      const updated = (
        changedId: number,
        changes: chrome.tabs.OnUpdatedInfo,
        tab: chrome.tabs.Tab,
      ) => {
        if (changedId !== id) return;
        if (
          changes.status === 'loading' ||
          (changes.url && changes.url !== 'about:blank')
        )
          started = true;
        // A new tab may still report its empty first page, which is not the one
        // opened here and would be read as "not signed in".
        if (
          started &&
          changes.status === 'complete' &&
          tab.url !== 'about:blank'
        ) {
          cleanup();
          resolve(tab);
        }
      };
      const removed = (removedId: number) => {
        if (removedId !== id) return;
        cleanup();
        reject(
          new PageReadError(
            'Der ILIAS-Hilfstab wurde geschlossen. Bitte erneut synchronisieren.',
            null,
            true,
          ),
        );
      };
      const keepAlive = setInterval(() => {
        void chrome.storage.session.get(HELPER_KEY).catch(() => {});
      }, 20000);
      const timer = setTimeout(() => {
        cleanup();
        reject(
          new PageReadError(
            'Die ILIAS-Seite lädt zu lange. ILIAS im Browser prüfen und erneut synchronisieren.',
          ),
        );
      }, timeout);
      chrome.tabs.onUpdated.addListener(updated);
      chrome.tabs.onRemoved.addListener(removed);
      void chrome.tabs.update(id, { url }).catch((e: unknown) => {
        cleanup();
        reject(
          new PageReadError(
            `ILIAS-Seite konnte nicht geöffnet werden. ${safeDiagnostic(e)}`,
          ),
        );
      });
    });
  }

  async function readPage(
    url: string,
    discovery: boolean,
    inventory = false,
  ): Promise<PageSnapshot> {
    if (!readableAddress(url, inventory))
      throw new PageReadError(
        'Dieser Link ist keine unterstützte ILIAS-Kurs- oder Ordnerseite.',
      );
    const external = new URL(url).origin !== KIT_ORIGIN;
    const requireAccess = async (target: string) => {
      const origin = new URL(target).origin;
      if (!(await chrome.permissions.contains({ origins: [origin + '/*'] }))) {
        await onExternalAccessNeeded?.(origin);
        throw new PageReadError(
          `Zugriff auf ${origin} fehlt. In der Erweiterung „Externe Kursseiten erlauben“ anklicken, danach die Dateiprüfung fortsetzen.`,
        );
      }
    };
    if (external) await requireAccess(url);
    const id = await helperTab();
    const tab = await navigate(id, url, inventory ? 60000 : LOAD_TIMEOUT_MS);
    if (lastStatus?.code === 429 || lastStatus?.code === 503) {
      const value = lastStatus.retryAfter;
      const seconds =
        value && /^\d+$/.test(value) ? Math.min(Number(value), 86400) : 0;
      const date = value ? Date.parse(value) : NaN;
      const delay = Math.max(
        15 * 60000,
        seconds * 1000,
        Number.isFinite(date) ? Math.min(date - Date.now(), 86400000) : 0,
      );
      throw new PageReadError(
        'ILIAS bittet um eine Pause. Bitte bis zur angezeigten Uhrzeit warten.',
        Date.now() + delay,
        true,
      );
    }
    if (networkError)
      throw new PageReadError(
        `ILIAS-Seite konnte nicht geladen werden. Verbindung prüfen und erneut versuchen. (${safeDiagnostic(networkError)})`,
      );
    if (inventory && redirectTarget) await requireAccess(redirectTarget);
    if (
      !tab.url ||
      (!inventory && new URL(tab.url).origin !== KIT_ORIGIN) ||
      /\/(login|shib_login)/i.test(new URL(tab.url).pathname)
    )
      throw new PageReadError(LOGIN_MESSAGE, null, true);
    if (inventory && !readableAddress(tab.url, true))
      throw new PageReadError(
        'Weiterleitung führt zu keiner unterstützten Kursseite.',
      );
    if (inventory && new URL(tab.url).origin !== KIT_ORIGIN)
      await requireAccess(tab.url);
    if (lastStatus?.code === 401)
      throw new PageReadError(
        external
          ? 'Anmeldung auf der externen Kursseite erforderlich.'
          : LOGIN_MESSAGE,
        null,
        !external,
      );
    if (lastStatus?.code === 403)
      throw new PageReadError(
        'Kein Zugriff auf diese ILIAS-Seite. Kurs im Browser öffnen und Zugriffsberechtigung prüfen.',
      );
    if (lastStatus && lastStatus.code >= 400)
      throw new PageReadError(
        `ILIAS-Seite antwortet mit Fehler ${lastStatus.code}. Bitte später erneut versuchen.`,
      );
    try {
      await chrome.scripting.executeScript({
        target: { tabId: id },
        files: ['content-page.js'],
      });
      const results = await chrome.scripting.executeScript({
        target: { tabId: id },
        func: async (
          favorites: boolean,
          inventory: boolean,
        ): Promise<{ page?: PageSnapshot; error?: string }> => {
          try {
            if (!window.__backOnTrackReadPage)
              throw new Error(
                'ILIAS-Seitenleser fehlt. Erweiterung neu laden.',
              );
            return {
              page: await window.__backOnTrackReadPage(favorites, inventory),
            };
          } catch (e) {
            return {
              error:
                e instanceof Error
                  ? e.message
                  : 'ILIAS-Seite konnte nicht gelesen werden.',
            };
          }
        },
        args: [discovery, inventory],
      });
      const result = results[0]?.result;
      if (result?.error)
        throw new PageReadError(
          result.error,
          null,
          new URL(tab.url).origin === KIT_ORIGIN &&
            /Anmeldung/i.test(result.error),
        );
      if (!result?.page)
        throw new PageReadError(
          'ILIAS-Seite konnte nicht gelesen werden. Bitte erneut versuchen.',
        );
      return result.page;
    } catch (e) {
      if (e instanceof PageReadError) throw e;
      throw new PageReadError(
        `ILIAS-Seite konnte nicht gelesen werden. ${safeDiagnostic(e)}`,
      );
    }
  }

  return {
    readPage: (url: string) => readPage(url, false),
    readInventoryPage: (url: string) => readPage(url, false, true),
    async scan(
      mode: 'discovery' | 'sync',
      selected: IliasLink[],
      cache: Record<string, CachedPage>,
    ) {
      const sourceDiscovery =
        mode === 'sync' && discoverer
          ? createSourceDiscovery(discoverer)
          : null;
      selected.forEach((course) => sourceDiscovery?.addManual(course));
      const first: PageSnapshot = {
        url: KIT_DASHBOARD_URL,
        title: 'ILIAS',
        course: null,
        category: null,
        links: [],
        warnings: [],
      };
      const seeds =
        mode === 'discovery'
          ? [{ url: KIT_DASHBOARD_URL, course: null, path: [] as string[] }]
          : selected.flatMap((course) => [
              {
                url: course.url,
                course,
                path: [] as string[],
              },
              ...(course.materialRoots ?? []).map((root) => ({
                url: root.url,
                course,
                path: [root.title],
              })),
            ]);
      const result = await crawlPages(
        first,
        seeds,
        {
          readPage,
          ...(sourceDiscovery
            ? { chooseLinks: sourceDiscovery.chooseLinks }
            : {}),
          cache,
          now: () => Date.now(),
          wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        },
        { discovery: mode === 'discovery', force: true },
      );
      const discovery = discoveredCourses(result.pages);
      if (mode === 'discovery') {
        const unknown = result.pages.reduce(
          (count, page) => count + (page.unrecognizedItems ?? 0),
          0,
        );
        if (unknown) {
          result.complete = false;
          result.warnings.push(
            `${unknown} Objekttitel ohne sicher erkannten Typ. Erkennung unvollständig.`,
          );
        }
        if (
          !discovery.sourceFound ||
          (!discovery.courses.length && !discovery.emptyConfirmed)
        ) {
          result.complete = false;
          result.warnings.push(
            'Keine Favoriten-Kurse erkannt. In ILIAS anmelden und die gewünschten Kurse als Favoriten hinzufügen.',
          );
        }
      }
      const batch = snapshotsToBatch(
        result.pages,
        new Date().toISOString(),
        result.complete,
        result.warnings,
      );
      if (sourceDiscovery)
        sourceDiscovery.apply(batch, result.complete, result.pages);
      if (sourceDiscovery && batch.courses.some((course) => !course.complete)) {
        result.complete = false;
        result.warnings.push(
          'Materialquellen sind teilweise ungeklärt. Modell und Kurslinks prüfen oder manuelle Links speichern.',
        );
      }
      return {
        batch,
        discovery,
        complete: result.complete,
        warnings: result.warnings,
        cache: result.cache,
        backoffUntil: result.backoffUntil,
      };
    },
    async close() {
      closed = true;
      chrome.webRequest.onHeadersReceived.removeListener(headers);
      chrome.webRequest.onErrorOccurred.removeListener(failed);
      if (tabId !== undefined) {
        await chrome.tabs.remove(tabId).catch(() => {});
        const state = await chrome.storage.session.get(HELPER_KEY);
        if (state[HELPER_KEY] === tabId)
          await chrome.storage.session.remove(HELPER_KEY);
        tabId = undefined;
      }
    },
  };
}
