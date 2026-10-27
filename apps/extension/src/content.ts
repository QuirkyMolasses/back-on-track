import { crawlPages } from '../../../packages/ilias/src/crawl';
import {
  extractPage,
  type PageSnapshot,
} from '../../../packages/ilias/src/index';
declare global {
  interface Window {
    __backOnTrackExtract?: (nested: boolean) => Promise<PageSnapshot[]>;
  }
}
window.__backOnTrackExtract = async (nested) => {
  const first = extractPage(document, location.href);
  if (!nested) return [first];
  const result = await crawlPages(
    first,
    first.links
      .filter(
        (l) =>
          ['crs', 'fold', 'sess', 'grp', 'exc'].includes(l.type) &&
          l.url !== first.url,
      )
      .map((l) => ({
        url: l.url,
        course: l.type === 'crs' ? l : first.course,
        path: l.type === 'crs' ? [] : [l.title],
      })),
    {
      fetch: fetch.bind(globalThis),
      parse: (html) => new DOMParser().parseFromString(html, 'text/html'),
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      cache: {},
    },
    { maxPages: 50 },
  );
  if (result.warnings.length)
    first.warnings.push('Seite nicht gelesen: ' + result.warnings.join(' '));
  return result.pages;
};
