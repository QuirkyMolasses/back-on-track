// Opens pages and files through the paired browser extension and turns both
// into text; PDF and Word files are read here, like an uploaded document.
import {
  WEB_LINKS,
  type LinkedPage,
  type PageLink,
} from '../../../packages/domain/src/web-links';
import { extractCourseDocument } from './course-documents';
import { errorText, type T } from './ui';
import { readLinksWithExtension } from './web-search';

export type ReadPage = LinkedPage & { links?: PageLink[] };

export async function readPages(
  extensionIds: string[],
  urls: string[],
  signal: AbortSignal,
  t: T,
  withLinks = false,
): Promise<{ pages: ReadPage[]; failed: { url: string; reason: string }[] }> {
  const pages: ReadPage[] = [];
  const failed: { url: string; reason: string }[] = [];
  for (const result of await readLinksWithExtension(
    extensionIds,
    urls,
    signal,
    withLinks,
  )) {
    if ('error' in result) {
      failed.push({ url: result.url, reason: result.error });
      continue;
    }
    if ('text' in result) {
      pages.push(result);
      continue;
    }
    try {
      const name =
        safeDecode(new URL(result.url).pathname.split('/').pop() ?? '').slice(
          0,
          200,
        ) || `link.${result.file.type}`;
      const bytes = Uint8Array.from(atob(result.file.data), (char) =>
        char.charCodeAt(0),
      );
      const file = new File(
        [bytes],
        name.toLowerCase().endsWith(`.${result.file.type}`)
          ? name
          : `${name}.${result.file.type}`,
      );
      const text = await extractCourseDocument(file, signal, t);
      pages.push({
        title: name.slice(0, 300),
        url: result.url,
        text: text.slice(0, WEB_LINKS.pageChars),
      });
    } catch (error) {
      signal.throwIfAborted();
      failed.push({ url: result.url, reason: errorText(error) });
    }
  }
  return { pages, failed };
}

function safeDecode(text: string) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
