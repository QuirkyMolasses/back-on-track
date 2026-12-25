import {
  WEB_SEARCH_ORIGINS,
  readableWebAddress,
} from '../../../packages/domain/src/web-search';
import type {
  ReadLinksRequest,
  ReadLinksResponse,
} from '../../../packages/domain/src/web-links';
import {
  contentKind,
  contentLimit,
  readLinks,
  type Downloaded,
} from '../../../packages/domain/src/web-reader';

/**
 * Opens the links of a question, without cookies or logins like a private
 * window. Pages come back as text; PDF and Word files as bytes, which the
 * app turns into text locally.
 */
export async function answerReadLinks(
  request: ReadLinksRequest,
): Promise<ReadLinksResponse> {
  const reply = { version: 1 as const, nonce: request.nonce };
  if (!(await chrome.permissions.contains({ origins: WEB_SEARCH_ORIGINS })))
    return { ...reply, ok: false, error: 'permission' };
  return {
    ...reply,
    ok: true,
    pages: await readLinks(request.urls, request.links ?? false, download),
  };
}

/** Downloads a public page or file up to the limit of its kind. */
export async function download(
  url: string,
  timeout: number,
): Promise<Downloaded> {
  const response = await fetch(url, {
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(timeout),
  });
  const type = response.headers.get('content-type') ?? '';
  const reply = { url: response.url, status: response.status, type };
  const limit =
    response.ok && readableWebAddress(response.url)
      ? contentLimit(contentKind(type, response.url))
      : 0;
  if (!limit || !response.body) {
    await response.body?.cancel();
    return { ...reply, bytes: new Uint8Array(), cut: false };
  }
  return { ...reply, ...(await readAll(response.body, limit)) };
}

/** The bytes of a body up to a limit. */
async function readAll(body: ReadableStream<Uint8Array>, limit: number) {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  let cut = false;
  while (!cut) {
    const { done, value } = await reader.read();
    if (done) break;
    cut = size + value.byteLength > limit;
    parts.push(cut ? value.subarray(0, limit - size) : value);
    size += parts.at(-1)!.byteLength;
  }
  if (cut) await reader.cancel();
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return { bytes, cut };
}
