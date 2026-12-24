import { z } from 'zod';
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
  /** Also return the links of each page (extension 1.18 or newer). */
  links = false,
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
