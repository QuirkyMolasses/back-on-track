import {
  WEB_SEARCH_ORIGINS,
  type WebSearchRequest,
  type WebSearchResponse,
} from '../../../packages/domain/src/web-search';
import { searchPages } from '../../../packages/domain/src/web-reader';
import { download } from './web-links';

class PermissionMissing extends Error {}

/**
 * Searches the web for the assistant from the user's own browser and reads
 * the first results. Result pages are read without cookies, like a private
 * window, so no logged-in page and no account is involved. Only when the
 * search engine refuses the quick request is its results page opened in an
 * inactive tab.
 */
export async function answerWebSearch(
  request: WebSearchRequest,
): Promise<WebSearchResponse> {
  const reply = { version: 1 as const, nonce: request.nonce };
  try {
    return { ...reply, ok: true, results: await searchWeb(request.query) };
  } catch (error) {
    if (!(error instanceof PermissionMissing))
      console.warn(
        'Web search failed:',
        error instanceof Error ? error.message : error,
      );
    return {
      ...reply,
      ok: false,
      error: error instanceof PermissionMissing ? 'permission' : 'failed',
      ...(!(error instanceof PermissionMissing) && {
        detail: (error instanceof Error
          ? error.message
          : 'Unknown error'
        ).slice(0, 200),
      }),
    };
  }
}

export async function webSearchAllowed() {
  return chrome.permissions.contains({ origins: WEB_SEARCH_ORIGINS });
}

async function searchWeb(query: string) {
  if (!(await webSearchAllowed())) throw new PermissionMissing();
  return searchPages(query, download, tabListing);
}

/** Loads the results page in a background tab and reads its HTML. */
async function tabListing(url: string) {
  const tab = await chrome.tabs.create({ url, active: false });
  const id = tab.id;
  if (id === undefined) throw new Error('No search tab could be opened.');
  try {
    await loaded(id, 20_000);
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: id },
      func: () => document.documentElement.outerHTML,
    });
    return typeof frame?.result === 'string' ? frame.result : '';
  } finally {
    await chrome.tabs.remove(id).catch(() => {});
  }
}

/** Waits until a tab has finished loading. */
export function loaded(id: number, timeout: number) {
  return new Promise<void>((resolve, reject) => {
    const done = (error?: Error) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      if (error) reject(error);
      else resolve();
    };
    const listener = (tabId: number, change: { status?: string }) => {
      if (tabId === id && change.status === 'complete') done();
    };
    const timer = setTimeout(
      () => done(new Error('The search page took too long to load.')),
      timeout,
    );
    chrome.tabs.onUpdated.addListener(listener);
    void chrome.tabs.get(id).then(
      (tab) => tab.status === 'complete' && done(),
      () => done(new Error('The search tab was closed.')),
    );
  });
}
