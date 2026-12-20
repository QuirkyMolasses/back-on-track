import {
  extractPage,
  extractFavoritePage,
  type IliasLink,
} from '../../../packages/ilias/src/index';
import {
  crawlPages,
  discoverySeeds,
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
  const first = (mode === 'discovery' ? extractFavoritePage : extractPage)(
    document,
    location.href,
  );
  const seeds =
    mode === 'discovery'
      ? discoverySeeds(first)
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
    // Each sync checks current HTML; cached ETags can still yield 304.
    { discovery: mode === 'discovery', force: true },
  );
  const discovery = discoveredCourses(result.pages);
  if (mode === 'discovery') {
    const unknown = result.pages.reduce(
      (count, p) => count + (p.unrecognizedItems ?? 0),
      0,
    );
    if (unknown) {
      result.complete = false;
      result.warnings.push(
        `${unknown} Objekttitel ohne sicher erkannten Typ. Erkennung unvollständig.`,
      );
    }
    if (!discovery.sourceFound) {
      result.complete = false;
      result.warnings.push(
        'Dashboard-Favoriten nicht gefunden. Dashboard öffnen, Favoriten anzeigen und erneut prüfen.',
      );
    }
    if (!discovery.courses.length && !discovery.emptyConfirmed) {
      result.complete = false;
      result.warnings.push(
        'Keine Kurse in den Dashboard-Favoriten erkannt. Kurse als Favoriten hinzufügen und erneut prüfen. Vorhandene Daten bleiben erhalten.',
      );
    }
  }
  return {
    batch: snapshotsToBatch(
      result.pages,
      new Date().toISOString(),
      result.complete,
      result.warnings,
    ),
    discovery,
    complete: result.complete,
    warnings: result.warnings,
    cache: result.cache,
    backoffUntil: result.backoffUntil,
  };
};
