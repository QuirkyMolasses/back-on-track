import { extractPage, type IliasLink } from '../../../packages/ilias/src/index';
import {
  crawlPages,
  discoveredCourses,
  snapshotsToBatch,
  type CachedPage,
} from '../../../packages/ilias/src/crawl';
declare global {
  interface Window {
    __backOnTrackSync?: (
      mode: 'discovery' | 'sync',
      selected: IliasLink[],
      cache: Record<string, CachedPage>,
    ) => Promise<{
      batch: ReturnType<typeof snapshotsToBatch>;
      discovery: ReturnType<typeof discoveredCourses>;
      complete: boolean;
      warnings: string[];
      cache: Record<string, CachedPage>;
      backoffUntil: number | null;
    }>;
  }
}
window.__backOnTrackSync = async (mode, selected, cache) => {
  const first = extractPage(document, location.href);
  const seeds =
    mode === 'discovery'
      ? (first.navigation ?? [])
          .filter((n) => n.kind === 'memberships' || n.kind === 'dashboard')
          .map((n) => ({ url: n.url, course: null, path: [] }))
      : selected.map((c) => ({ url: c.url, course: c, path: [] }));
  const result = await crawlPages(
    first,
    seeds,
    {
      fetch: fetch.bind(globalThis),
      parse: (html) => new DOMParser().parseFromString(html, 'text/html'),
      wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
      cache,
    },
    { discovery: mode === 'discovery' },
  );
  return {
    batch: snapshotsToBatch(
      result.pages,
      new Date().toISOString(),
      result.complete,
      result.warnings,
    ),
    discovery: discoveredCourses(result.pages),
    complete: result.complete,
    warnings: result.warnings,
    cache: result.cache,
    backoffUntil: result.backoffUntil,
  };
};
