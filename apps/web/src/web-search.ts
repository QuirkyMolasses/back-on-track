import {
  WEB_SEARCH,
  webSearchResponseSchema,
  type WebSearchRequest,
  type WebSource,
} from '../../../packages/domain/src/web-search';
import {
  readLinksResponseSchema,
  type LinkResult,
  type ReadLinksRequest,
} from '../../../packages/domain/src/web-links';

/** Why a web search could not run; each has its own message in the app. */
export class WebSearchProblem extends Error {
  constructor(
    readonly reason: 'extension' | 'permission' | 'failed',
    /** The extension's short technical reason, if it gave one. */
    readonly detail = '',
  ) {
    super(reason);
  }
}

/** Remembers on this device whether new questions search the web. */
const WEB_SEARCH_ON = 'back-on-track:assistant-web-search';
export const webSearchPreferred = () =>
  localStorage.getItem(WEB_SEARCH_ON) === 'true';
export const preferWebSearch = (on: boolean) =>
  localStorage.setItem(WEB_SEARCH_ON, String(on));

/**
 * Asks the paired browser extension to search the web and read the first
 * pages. Only the question goes to the extension, never memory or
 * documents; the extension sends it to the search engine.
 */
export async function searchWithExtension(
  extensionIds: string[],
  question: string,
  signal: AbortSignal,
): Promise<WebSource[]> {
  if (
    !extensionIds.length ||
    typeof chrome === 'undefined' ||
    !chrome.runtime?.sendMessage
  )
    throw new WebSearchProblem('extension');
  const query = question.replace(/\s+/g, ' ').trim().slice(0, WEB_SEARCH.query);
  let problem = new WebSearchProblem('extension');
  for (const id of extensionIds) {
    const request: WebSearchRequest = {
      kind: 'back-on-track/web-search',
      version: 1,
      nonce: crypto.randomUUID(),
      query,
    };
    const answer = await Promise.race([
      chrome.runtime.sendMessage(id, request).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 60_000)),
      new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        }),
      ),
    ]);
    const response = webSearchResponseSchema.safeParse(answer);
    // An older extension, or one that is not installed here, does not
    // answer; the next paired extension may.
    if (!response.success || response.data.nonce !== request.nonce) continue;
    if (response.data.ok) return response.data.results ?? [];
    problem = new WebSearchProblem(
      response.data.error ?? 'failed',
      response.data.detail,
    );
  }
  throw problem;
}

/**
 * Asks the paired browser extension to open the links of a question. Pages
 * come back as text; PDF and Word files as bytes for local extraction.
 */
export async function readLinksWithExtension(
  extensionIds: string[],
  urls: string[],
  signal: AbortSignal,
): Promise<LinkResult[]> {
  if (
    !extensionIds.length ||
    typeof chrome === 'undefined' ||
    !chrome.runtime?.sendMessage
  )
    throw new WebSearchProblem('extension');
  let problem = new WebSearchProblem('extension');
  for (const id of extensionIds) {
    const request: ReadLinksRequest = {
      kind: 'back-on-track/read-links',
      version: 1,
      nonce: crypto.randomUUID(),
      urls,
    };
    const answer = await Promise.race([
      chrome.runtime.sendMessage(id, request).catch(() => null),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 60_000)),
      new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        }),
      ),
    ]);
    const response = readLinksResponseSchema.safeParse(answer);
    if (!response.success || response.data.nonce !== request.nonce) continue;
    if (response.data.ok) return response.data.pages ?? [];
    problem = new WebSearchProblem(
      response.data.error ?? 'failed',
      response.data.detail,
    );
  }
  throw problem;
}
