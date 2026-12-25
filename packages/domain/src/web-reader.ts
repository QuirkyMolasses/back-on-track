// Turns what a device downloaded into pages, files and search results for
// the assistant. The browser extension and the Android app download in their
// own ways (without cookies); what they make of it is the same.
import {
  SEARCH_ENGINE,
  WEB_SEARCH,
  pageText,
  parseSearchResults,
  readableWebAddress,
  type WebSource,
} from './web-search';
import { WEB_LINKS, pageLinks, type LinkResult } from './web-links';

export type Downloaded = {
  /** The address after redirects. */
  url: string;
  status: number;
  /** The content type as the site sent it. */
  type: string;
  /** Empty for anything that is neither a page nor a readable file. */
  bytes: Uint8Array;
  /** The rest did not fit the limit of its kind. */
  cut: boolean;
};
export type Download = (url: string, timeout: number) => Promise<Downloaded>;

const FILES: Record<string, 'pdf' | 'docx'> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    'docx',
};
/** What can be done with a reply: read as a page, as a file, or nothing. */
export function contentKind(type: string, url: string) {
  const name = type.split(';')[0]!.trim().toLowerCase();
  if (/text\/html|application\/xhtml|text\/plain/.test(name)) return 'page';
  if (FILES[name]) return FILES[name];
  if (name !== '' && name !== 'application/octet-stream') return null;
  const path = new URL(url).pathname.toLowerCase();
  return path.endsWith('.pdf') ? 'pdf' : path.endsWith('.docx') ? 'docx' : null;
}
/** Bytes read of each kind: a page keeps its beginning, a file fails. */
export const contentLimit = (kind: ReturnType<typeof contentKind>) =>
  kind === 'page' ? WEB_SEARCH.pageBytes : kind ? WEB_LINKS.fileBytes : 0;

const html = ({ type, bytes }: Downloaded) => {
  const text = new TextDecoder().decode(bytes);
  return /text\/plain/.test(type)
    ? `<body>${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</body>`
    : text;
};

/** Opens a link: a page as text, a PDF or Word file as bytes. */
export async function readLink(
  url: string,
  withLinks: boolean,
  download: Download,
): Promise<LinkResult> {
  if (!readableWebAddress(url)) throw new Error('Not a public HTTPS address.');
  const reply = await download(url, 20_000);
  if (reply.status < 200 || reply.status > 299)
    throw new Error(`The site answered ${reply.status}.`);
  if (!readableWebAddress(reply.url))
    throw new Error('The link leads to a private address.');
  const kind = contentKind(reply.type, reply.url);
  if (!kind) {
    const name = reply.type.split(';')[0]!.trim().toLowerCase();
    throw new Error(`This kind of file cannot be read (${name || 'unknown'}).`);
  }
  if (kind !== 'page') {
    if (reply.cut) throw new Error('The file is larger than 15 MB.');
    return { url, file: { type: kind, data: base64(reply.bytes) } };
  }
  const page = html(reply);
  const read = pageText(page, WEB_LINKS.pageChars);
  if (!read.text) throw new Error('The page has no readable text.');
  return {
    url,
    title: (read.title || url).slice(0, 300),
    text: read.text,
    ...(withLinks && { links: pageLinks(page, reply.url) }),
  };
}

/** Several links at once; one that fails says why. */
export const readLinks = (
  urls: string[],
  withLinks: boolean,
  download: Download,
) =>
  Promise.all(
    urls.map((url) =>
      readLink(url, withLinks, download).catch(
        (error: unknown): LinkResult => ({
          url,
          error: (error instanceof Error ? error.message : 'Failed').slice(
            0,
            200,
          ),
        }),
      ),
    ),
  );

/**
 * Searches the web and reads the first results. The quick, invisible request
 * comes first. The engine sometimes answers it with a check page instead of
 * results; `browse` then loads the same page the way normal browsing does.
 */
export async function searchPages(
  query: string,
  download: Download,
  browse: (url: string) => Promise<string>,
): Promise<WebSource[]> {
  const search = new URL(SEARCH_ENGINE);
  search.searchParams.set('q', query);
  const page = async (url: string, timeout: number) => {
    if (!readableWebAddress(url)) return null;
    const reply = await download(url, timeout);
    return reply.status >= 200 &&
      reply.status <= 299 &&
      readableWebAddress(reply.url) &&
      contentKind(reply.type, reply.url) === 'page'
      ? html(reply)
      : null;
  };
  let found = await page(search.href, 15_000).then(
    (listing) => (listing ? parseSearchResults(listing) : []),
    () => [],
  );
  if (!found.length) found = parseSearchResults(await browse(search.href));
  found = found.slice(0, WEB_SEARCH.results);
  if (!found.length)
    throw new Error(
      'The search engine showed no results (perhaps a check page).',
    );
  // The pages are read at the same time; a page that fails keeps the
  // engine's short summary, so one slow site does not hold up the answer.
  return Promise.all(
    found.map(async (result) => {
      const text = await page(result.url, 10_000).catch(() => null);
      const read = text ? pageText(text) : null;
      return {
        title: (read?.title || result.title).slice(0, 300),
        url: result.url,
        text: (read?.text || result.snippet).slice(0, WEB_SEARCH.pageChars),
      };
    }),
  );
}

function base64(bytes: Uint8Array) {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}
