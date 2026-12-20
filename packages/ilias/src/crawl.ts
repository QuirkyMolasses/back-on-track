import {
  extractPage,
  extractFavoritePage,
  KIT_ORIGIN,
  KIT_DASHBOARD_URL,
  type PageSnapshot,
  type IliasLink,
} from './index';
import {
  materialSourceId,
  type MaterialFolder,
} from '../../domain/src/material-sources';
import {
  syncBatchSchema,
  safeDiagnostic,
  type SyncBatch,
} from '../../domain/src/integration';
export const CRAWL_LIMITS = {
  maxPages: 60,
  maxDepth: 7,
  delayMs: 2000,
  cacheMs: 30 * 60 * 1000,
  intervalMinutes: 360,
  maxBytes: 2_000_000,
  maxRunMs: 150000,
};
export interface CachedPage {
  at: number;
  page: PageSnapshot;
  etag: string | null;
  modified: string | null;
}
interface CrawlCommonDependencies {
  wait: (ms: number) => Promise<void>;
  now: () => number;
  cache: Record<string, CachedPage>;
  chooseLinks?: (page: PageSnapshot) => Promise<IliasLink[]>;
}
export type CrawlDependencies = CrawlCommonDependencies &
  (
    | {
        readPage: (url: string, discovery: boolean) => Promise<PageSnapshot>;
        fetch?: never;
        parse?: never;
      }
    | {
        readPage?: never;
        fetch: typeof fetch;
        parse: (html: string) => Document;
      }
  );
export class PageReadError extends Error {
  constructor(
    message: string,
    readonly backoffUntil: number | null = null,
    readonly stop = false,
  ) {
    super(message);
  }
}
export interface CrawlResult {
  pages: PageSnapshot[];
  complete: boolean;
  warnings: string[];
  cache: Record<string, CachedPage>;
  backoffUntil: number | null;
}
export function discoverySeeds(first: PageSnapshot) {
  const navigation = first.navigation ?? [];
  const dashboards = navigation.filter((n) => n.kind === 'dashboard');
  const urls = first.favoritesFound
    ? navigation.filter((n) => n.kind === 'next').map((n) => n.url)
    : dashboards.length
      ? dashboards.map((n) => n.url)
      : [KIT_DASHBOARD_URL];
  return [...new Set(urls)].map((url) => ({
    url,
    course: null,
    path: [] as string[],
  }));
}
export async function crawlPages(
  first: PageSnapshot,
  seeds: {
    url: string;
    course: IliasLink | null;
    path: string[];
    folderIds?: string[];
  }[],
  deps: CrawlDependencies,
  options: { discovery?: boolean; force?: boolean; maxPages?: number } = {},
): Promise<CrawlResult> {
  const pages = [first],
    warnings: string[] = [];
  const queue = seeds.map((s) => ({ ...s, depth: 0 }));
  const visited = new Set<string>();
  let complete = true,
    backoffUntil: number | null = null;
  let requests = 0;
  let started = deps.now();
  while (
    queue.length &&
    visited.size < (options.maxPages ?? CRAWL_LIMITS.maxPages)
  ) {
    if (deps.now() - started > CRAWL_LIMITS.maxRunMs) {
      complete = false;
      warnings.push(
        'Zeitlimit erreicht. Weitere Inhalte bei einer späteren Prüfung lesen.',
      );
      break;
    }
    const next = queue.shift()!;
    if (visited.has(next.url)) continue;
    visited.add(next.url);
    if (next.depth > CRAWL_LIMITS.maxDepth) {
      complete = false;
      warnings.push('Maximale Ordnertiefe erreicht.');
      continue;
    }
    if (new URL(next.url).origin !== KIT_ORIGIN) continue;
    try {
      // Old cache entries may contain an unscoped dashboard/membership inventory.
      const entry = deps.cache[next.url];
      const cached =
        options.discovery && typeof entry?.page.favoritesFound !== 'boolean'
          ? undefined
          : entry;
      let page: PageSnapshot;
      if (deps.readPage) {
        if (requests++) await deps.wait(CRAWL_LIMITS.delayMs);
        page = await deps.readPage(next.url, Boolean(options.discovery));
        deps.cache[next.url] = {
          page: structuredClone(page),
          at: deps.now(),
          etag: null,
          modified: null,
        };
      } else if (
        cached &&
        !options.force &&
        deps.now() - cached.at < CRAWL_LIMITS.cacheMs
      )
        page = structuredClone(cached.page);
      else {
        if (requests++) await deps.wait(CRAWL_LIMITS.delayMs);
        const headers: Record<string, string> = {};
        if (cached?.etag) headers['If-None-Match'] = cached.etag;
        if (cached?.modified) headers['If-Modified-Since'] = cached.modified;
        const response = await deps.fetch(next.url, {
          credentials: 'same-origin',
          redirect: 'error',
          headers,
          signal: AbortSignal.timeout(15000),
        });
        if (response.status === 429 || response.status === 503) {
          const seconds = Number(response.headers.get('Retry-After'));
          backoffUntil =
            deps.now() +
            Math.max(
              15 * 60,
              Number.isFinite(seconds) ? Math.min(seconds, 86400) : 0,
            ) *
              1000;
          throw new Error('ILIAS begrenzt Anfragen; Synchronisation pausiert.');
        }
        if (response.status === 401 || response.status === 403)
          throw new Error('Anmeldung oder Kurszugriff fehlt.');
        if (response.status === 304 && cached)
          page = structuredClone(cached.page);
        else {
          if (
            !response.ok ||
            !response.headers.get('content-type')?.includes('text/html')
          )
            throw new Error(`ILIAS HTTP ${response.status}`);
          const reader = response.body?.getReader();
          const chunks: Uint8Array[] = [];
          let length = 0;
          if (!reader) throw new Error('Leere ILIAS-Antwort');
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > CRAWL_LIMITS.maxBytes) {
              await reader.cancel();
              throw new Error('ILIAS-Seite überschreitet Größenlimit');
            }
            chunks.push(value);
          }
          const bytes = new Uint8Array(length);
          let offset = 0;
          for (const chunk of chunks) {
            bytes.set(chunk, offset);
            offset += chunk.length;
          }
          page = (options.discovery ? extractFavoritePage : extractPage)(
            deps.parse(new TextDecoder().decode(bytes)),
            next.url,
          );
        }
        deps.cache[next.url] = {
          page: structuredClone(page),
          at: deps.now(),
          etag: response.headers.get('etag'),
          modified: response.headers.get('last-modified'),
        };
      }
      if (page.course && next.course && page.course.id !== next.course.id)
        throw new PageReadError(
          'Der Ordner gehört zu einem anderen Kurs. Bitte den gespeicherten Link prüfen.',
        );
      page.course ??= next.course;
      const currentId = materialSourceId(next.url);
      page.folderIds = [
        ...new Set([
          ...(next.folderIds ?? []),
          ...(page.course ? [page.course.id] : []),
          ...(currentId ? [currentId] : []),
        ]),
      ].slice(-20);
      // Keep the complete hierarchy only in normalized metadata, never page HTML.
      page.category = next.path.length
        ? next.path.join(' / ').slice(0, 300)
        : page.category;
      pages.push(page);
      const nav = page.navigation ?? [];
      for (const n of nav.filter((n) => n.kind === 'next'))
        queue.push({
          url: n.url,
          course: page.course,
          path: next.path,
          folderIds: page.folderIds,
          depth: next.depth + 1,
        });
      if (!options.discovery) {
        let links = page.links;
        if (deps.chooseLinks) {
          const before = deps.now();
          try {
            links = await deps.chooseLinks(page);
          } finally {
            started += deps.now() - before;
          }
        }
        for (const link of links.filter((l) =>
          ['fold', 'sess', 'grp', 'exc'].includes(l.type),
        ))
          queue.push({
            url: link.url,
            course: page.course,
            path: [...next.path, link.title].slice(-20),
            folderIds: page.folderIds,
            depth: next.depth + 1,
          });
      }
    } catch (e) {
      complete = false;
      const label = next.path.at(-1) ?? next.course?.title;
      warnings.push(`${label ? `${label}: ` : ''}${safeDiagnostic(e)}`);
      if (e instanceof PageReadError) backoffUntil = e.backoffUntil;
      if (backoffUntil || (e instanceof PageReadError && e.stop)) break;
    }
  }
  if (
    queue.length &&
    visited.size >= (options.maxPages ?? CRAWL_LIMITS.maxPages)
  ) {
    complete = false;
    warnings.push(
      'Seitenlimit erreicht; nicht gelesene Inhalte werden nicht als gelöscht markiert.',
    );
  }
  for (const key of Object.keys(deps.cache)
    .sort((a, b) => deps.cache[b]!.at - deps.cache[a]!.at)
    .slice(200))
    delete deps.cache[key];
  return { pages, complete, warnings, cache: deps.cache, backoffUntil };
}
export function discoveredCourses(pages: PageSnapshot[]) {
  const result = new Map<string, IliasLink>();
  for (const p of pages) {
    if (!p.favoritesFound) continue;
    for (const l of p.links) if (l.type === 'crs') result.set(l.id, l);
  }
  return {
    courses: [...result.values()],
    coverage: 'visible-only' as const,
    scope: 'favorites' as const,
    sourceFound: pages.some((p) => p.favoritesFound),
    emptyConfirmed:
      !result.size && pages.some((p) => p.favoritesEmptyConfirmed),
  };
}
export function snapshotsToBatch(
  pages: PageSnapshot[],
  checkedAt: string,
  complete: boolean,
  warnings: string[] = [],
): SyncBatch {
  const courses = new Map<string, SyncBatch['courses'][number]>();
  for (const page of pages) {
    if (!page.course) continue;
    const crs = page.course;
    if (!courses.has(crs.id))
      courses.set(crs.id, {
        id: crs.id,
        title: crs.title,
        url: crs.url,
        complete,
        documents: [],
        folders: [],
        warnings: [...warnings, ...page.warnings].slice(0, 100),
      });
    const target = courses.get(crs.id)!;
    for (const folder of page.links.filter((l) =>
      ['fold', 'sess', 'grp', 'exc'].includes(l.type),
    ))
      if (!target.folders!.some((f) => f.id === folder.id))
        target.folders!.push({
          id: folder.id,
          title: folder.title,
          url: folder.url,
        } satisfies MaterialFolder);
    for (const doc of page.links.filter(
      (l) => !['crs', 'fold', 'sess', 'grp', 'exc'].includes(l.type),
    )) {
      if (target.documents.some((d) => d.id === doc.id)) continue;
      target.documents.push({
        id: doc.id,
        title: doc.title,
        url: doc.url,
        objectType: doc.type,
        objectId: doc.objectId ?? null,
        documentId: doc.documentId ?? null,
        folderPath: page.category ? page.category.split(' / ') : [],
        folderIds: page.folderIds,
        format: doc.format ?? null,
        description: doc.description ?? '',
        uploadedOn: doc.uploadedOn,
        modifiedOn: doc.modifiedOn ?? null,
        detectedAt: checkedAt,
      });
    }
  }
  return syncBatchSchema.parse({
    version: 2,
    sourceKey: 'browser',
    checkedAt,
    courses: [...courses.values()],
  });
}
