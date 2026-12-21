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
 * the first results. Requests go out without cookies, like a private
 * window, so no logged-in page and no account is involved.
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
  const listing = await download(search.href, 15_000);
  if (!listing) throw new Error('The search engine did not answer.');
  const found = parseSearchResults(listing.html).slice(0, WEB_SEARCH.results);
  // No results usually means the engine showed a check page instead; the
  // user is told, rather than getting an answer without the web.
  if (!found.length) throw new Error('The search engine returned no results.');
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
