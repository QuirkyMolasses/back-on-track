import { extractPage, type IliasLink } from '../../../packages/ilias/src/index';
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
  const first = extractPage(document, location.href);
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
    // Explicit discovery refreshes the HTML; cached ETags can still yield 304.
    { discovery: mode === 'discovery', force: mode === 'discovery' },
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
    if (discovery.coverage !== 'memberships') {
      result.complete = false;
      result.warnings.push(
        'Mitgliedschaftsübersicht nicht gelesen. Nur sichtbare Kurse erkannt; keine vollständige Kursliste.',
      );
    }
    if (
      discovery.coverage === 'memberships' &&
      !result.pages.some(
        (p) =>
          p.discoveryKind === 'memberships' &&
          p.links.some((l) => l.type === 'crs'),
      )
    ) {
      result.complete = false;
      result.warnings.push(
        'In der Mitgliedschaftsübersicht keine Kurse erkannt. Vorhandene Kurszuordnungen bleiben erhalten.',
      );
    }
    if (!discovery.courses.length) {
      result.complete = false;
      result.warnings.push(
        'Keine Kurse erkannt. In ILIAS „Meine Kurse und Gruppen“ öffnen und erneut prüfen.',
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
