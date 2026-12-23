import {
  WEB_SEARCH_ORIGINS,
  pageText,
  readableWebAddress,
} from '../../../packages/domain/src/web-search';
import {
  WEB_LINKS,
  pageLinks,
  type LinkResult,
  type ReadLinksRequest,
  type ReadLinksResponse,
} from '../../../packages/domain/src/web-links';

const fileTypes: Record<string, 'pdf' | 'docx'> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    'docx',
};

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
  const pages = await Promise.all(
    request.urls.map((url) =>
      openLink(url, request.links).catch((error: unknown): LinkResult => ({
        url,
        error: (error instanceof Error ? error.message : 'Failed').slice(
          0,
          200,
        ),
      })),
    ),
  );
  return { ...reply, ok: true, pages };
}

async function openLink(url: string, withLinks = false): Promise<LinkResult> {
  if (!readableWebAddress(url)) throw new Error('Not a public HTTPS address.');
  const response = await fetch(url, {
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`The site answered ${response.status}.`);
  }
  if (!readableWebAddress(response.url)) {
    await response.body.cancel();
    throw new Error('The link leads to a private address.');
  }
  const type = (response.headers.get('content-type') ?? '')
    .split(';')[0]!
    .trim()
    .toLowerCase();
  const path = new URL(response.url).pathname.toLowerCase();
  const file =
    fileTypes[type] ??
    (type === 'application/octet-stream' || type === ''
      ? path.endsWith('.pdf')
        ? 'pdf'
        : path.endsWith('.docx')
          ? 'docx'
          : undefined
      : undefined);
  if (file) {
    const bytes = await readAll(response.body, WEB_LINKS.fileBytes);
    if (!bytes) throw new Error('The file is larger than 15 MB.');
    return { url, file: { type: file, data: base64(bytes) } };
  }
  if (!/text\/html|application\/xhtml|text\/plain/.test(type)) {
    await response.body.cancel();
    throw new Error(`This kind of file cannot be read (${type || 'unknown'}).`);
  }
  // A page is read up to 1.5 MB; longer pages keep their beginning.
  const bytes = await readAll(response.body, 1_500_000, true);
  const html = new TextDecoder().decode(bytes!);
  const read = pageText(
    type === 'text/plain'
      ? `<body>${html.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</body>`
      : html,
    WEB_LINKS.pageChars,
  );
  if (!read.text) throw new Error('The page has no readable text.');
  return {
    url,
    title: (read.title || url).slice(0, 300),
    text: read.text,
    ...(withLinks && { links: pageLinks(html, response.url) }),
  };
}

/** All bytes of a body up to a limit; null when it is longer (unless cut). */
async function readAll(
  body: ReadableStream<Uint8Array>,
  limit: number,
  cut = false,
) {
  const reader = body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      if (!cut) return null;
      parts.push(value.subarray(0, value.byteLength - (size - limit)));
      size = limit;
      break;
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  return bytes;
}

function base64(bytes: Uint8Array) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}
