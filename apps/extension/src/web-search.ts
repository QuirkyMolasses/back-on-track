import {
  SEARCH_ENGINE,
  WEB_SEARCH,
  WEB_SEARCH_ORIGINS,
  pageText,
  parseSearchResults,
  readableWebAddress,
  type WebSearchRequest,
  type WebSearchResponse,
  type WebSource,
} from '../../../packages/domain/src/web-search';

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

async function searchWeb(query: string): Promise<WebSource[]> {
  if (!(await webSearchAllowed())) throw new PermissionMissing();
  const search = new URL(SEARCH_ENGINE);
  search.searchParams.set('q', query);
  // The quick, invisible request first. The engine sometimes answers it
  // with a check page instead of results; a real (inactive) tab then loads
  // the same page the way normal browsing does.
  let found = await quickListing(search.href).catch(() => []);
  if (!found.length) found = parseSearchResults(await tabListing(search.href));
  found = found.slice(0, WEB_SEARCH.results);
  if (!found.length)
    throw new Error(
      'The search engine showed no results (perhaps a check page).',
    );
  // The pages are read at the same time; a page that fails keeps the
  // engine's short summary, so one slow site does not hold up the answer.
  return Promise.all(
    found.map(async (result) => {
      const page = await download(result.url, 10_000).catch(() => null);
      const read = page ? pageText(page.html) : null;
      return {
        title: (read?.title || result.title).slice(0, 300),
        url: result.url,
        text: (read?.text || result.snippet).slice(0, WEB_SEARCH.pageChars),
      };
    }),
  );
}

async function quickListing(url: string) {
  const listing = await download(url, 15_000);
  return listing ? parseSearchResults(listing.html) : [];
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

/** A page's HTML, read up to a size limit; null for anything but a page. */
async function download(url: string, timeout: number) {
  if (!readableWebAddress(url)) return null;
  const response = await fetch(url, {
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(timeout),
  });
  const type = response.headers.get('content-type') ?? '';
  if (
    !response.ok ||
    !response.body ||
    !readableWebAddress(response.url) ||
    !/text\/html|application\/xhtml|text\/plain/.test(type)
  ) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let html = '';
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    html += decoder.decode(value, { stream: true });
    if (bytes > WEB_SEARCH.pageBytes) {
      await reader.cancel();
      break;
    }
  }
  return { html: /text\/plain/.test(type) ? escapePlain(html) : html };
}

const escapePlain = (text: string) =>
  `<body>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</body>`;
