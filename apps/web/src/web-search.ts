import { z } from 'zod';
import { phoneBrowse, phoneDownload, readsTheWeb } from './native-app';
import {
  readLinks,
  searchPages,
} from '../../../packages/domain/src/web-reader';
import type { PrivateVaultController } from './private-vault-controller';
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

/** Stands for the Android app, which reads the web by itself. */
const THIS_PHONE = 'this-phone';
/**
 * Who can read the web on this device: the phone itself, or the browser
 * extensions paired with this account. Empty when nobody can.
 */
export const webReaders = async (vault: PrivateVaultController) =>
  readsTheWeb() ? [THIS_PHONE] : pairedExtensionIds(vault);
/** False where neither the phone nor any extension can be asked. */
export const canReadWeb = () =>
  readsTheWeb() ||
  (typeof chrome !== 'undefined' && Boolean(chrome.runtime?.sendMessage));

/** The phone's work, given up when the user stops the answer. */
const onPhone = <R>(work: Promise<R>, signal: AbortSignal) =>
  Promise.race([
    work,
    new Promise<never>((_, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener('abort', () => reject(signal.reason), {
        once: true,
      });
    }),
  ]).catch((error: unknown) => {
    signal.throwIfAborted();
    throw new WebSearchProblem(
      'failed',
      (error instanceof Error ? error.message : 'Unknown error').slice(0, 200),
    );
  });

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
  const query = question.replace(/\s+/g, ' ').trim().slice(0, WEB_SEARCH.query);
  if (extensionIds.includes(THIS_PHONE))
    return onPhone(searchPages(query, phoneDownload, phoneBrowse), signal);
  if (
    !extensionIds.length ||
    typeof chrome === 'undefined' ||
    !chrome.runtime?.sendMessage
  )
    throw new WebSearchProblem('extension');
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
  /** Also return the links of each page (extension 1.18 or newer). */
  links = false,
): Promise<LinkResult[]> {
  if (extensionIds.includes(THIS_PHONE))
    return onPhone(readLinks(urls, links, phoneDownload), signal);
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
      ...(links && { links: true as const }),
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

/**
 * Extensions paired with this account (revoked ones left out), from this
 * device's copy: no need to wait for the sync queue.
 */
export async function pairedExtensionIds(vault: PrivateVaultController) {
  const integration = z
    .object({
      connections: z
        .array(
          z.object({
            extension_id: z.string().nullish(),
            revoked: z.boolean().nullish(),
          }),
        )
        .catch([]),
    })
    .safeParse(
      await vault
        .peek('/api/integration')
        .catch(() => vault.api('/api/integration', 'GET')),
    );
  return integration.success
    ? integration.data.connections.flatMap((row) =>
        row.extension_id && !row.revoked ? [row.extension_id] : [],
      )
    : [];
}
