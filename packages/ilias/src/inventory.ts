import { z } from 'zod';
import {
  inventoryEntrySchema,
  safeDiagnostic,
  type InventoryEntry,
  inventoryPageReadSchema,
  fileScanDetailsSchema,
  inventoryPageUrlSchema,
  externalInventoryId,
} from '../../domain/src/index';
import { type IliasLink, type PageSnapshot, KIT_ORIGIN } from './index';
import { CRAWL_LIMITS, PageReadError } from './crawl';

export const INVENTORY_LIMITS = {
  ...CRAWL_LIMITS,
  maxPages: 500,
  maxDepth: 25,
  maxRunMs: 20 * 60 * 1000,
  maxBytes: 5_000_000,
};

const branch = z.object({
  url: z.string().url(),
  parentIds: z.array(z.string()).max(40),
  folderPath: z.array(z.string().max(300)).max(40),
  depth: z.number().int().nonnegative(),
  error: z.string().max(1000).optional(),
});
export const inventoryCheckpointSchema = z.object({
  version: z.literal(1),
  readerVersion: z.literal(2).optional(),
  courseId: z.string(),
  startedAt: z.number(),
  updatedAt: z.number().optional(),
  queue: z.array(branch).max(10000),
  visited: z.array(z.string()).max(10000),
  entries: z.array(inventoryEntrySchema).max(10000),
  pages: z.array(inventoryPageReadSchema).max(10000).default([]),
  warnings: z.array(z.string().max(1000)).max(100).default([]),
  failure: z
    .object({ url: z.string(), message: z.string().max(1000) })
    .nullable()
    .default(null),
});
export type InventoryCheckpoint = z.infer<typeof inventoryCheckpointSchema>;
export function newInventoryCheckpoint(
  course: IliasLink,
  now = Date.now(),
): InventoryCheckpoint {
  return {
    version: 1,
    readerVersion: 2,
    courseId: course.id,
    startedAt: now,
    updatedAt: now,
    queue: [{ url: course.url, parentIds: [], folderPath: [], depth: 0 }],
    visited: [],
    entries: [],
    pages: [],
    warnings: [],
    failure: null,
  };
}

/** A parser-only crawl. Persist after each page; only a finished tree can replace a baseline. */
export async function readInventory(
  course: IliasLink,
  checkpoint: InventoryCheckpoint,
  deps: {
    readPage: (url: string) => Promise<PageSnapshot>;
    save: (checkpoint: InventoryCheckpoint) => Promise<void>;
    wait: (ms: number) => Promise<void>;
    now: () => number;
  },
  limits = INVENTORY_LIMITS,
) {
  const state = structuredClone(checkpoint);
  state.pages ??= [];
  state.warnings = [];
  state.failure = null;
  const entries = new Map(state.entries.map((e) => [e.id, e]));
  const visited = new Set(state.visited);
  const started = deps.now();
  let pages = 0,
    backoffUntil: number | null = null,
    stopped = false;
  const warnings: string[] = [];
  const deferred: InventoryCheckpoint['queue'] = [];
  while (
    state.queue.length &&
    pages < limits.maxPages &&
    deps.now() - started < limits.maxRunMs
  ) {
    const next = state.queue[0]!;
    if (visited.has(next.url)) {
      state.queue.shift();
      continue;
    }
    if (next.depth > limits.maxDepth) {
      warnings.push('Maximale Ordnertiefe erreicht; Inventar unvollständig.');
      state.failure = { url: next.url, message: warnings[0]! };
      deferred.push({ ...next, error: warnings.at(-1)! });
      state.queue.shift();
      continue;
    }
    try {
      if (!inventoryPageUrlSchema.safeParse(next.url).success)
        throw new Error('Nicht unterstützte Inventar-Adresse.');
      await deps.wait(limits.delayMs);
      pages++;
      const page = await deps.readPage(next.url);
      const expected = new URL(next.url);
      const opened = new URL(page.url);
      const ref = (url: URL) =>
        url.pathname.match(/goto\.php\/[a-z]+\/(\d+)/)?.[1] ??
        url.searchParams.get('ref_id') ??
        url.searchParams.get('target')?.match(/^[a-z]+_(\d+)$/)?.[1];
      const externalPath = (url: URL) =>
        url.pathname.replace(/\/(?:index\.html?)?$/i, '');
      if (
        !inventoryPageUrlSchema.safeParse(page.url).success ||
        (expected.origin === KIT_ORIGIN &&
          !/\/webr\//.test(expected.pathname) &&
          (opened.origin !== KIT_ORIGIN ||
            (ref(expected) && ref(opened) !== ref(expected)))) ||
        (expected.origin !== KIT_ORIGIN &&
          (expected.hostname !== opened.hostname ||
            externalPath(expected) !== externalPath(opened))) ||
        /^(kein zugriffsrecht|zugriff verweigert|access denied|permission denied|404|page not found|not found|seite nicht gefunden)/i.test(
          page.title.trim(),
        )
      )
        throw new Error(
          'Die erwartete ILIAS-Seite wurde nicht erreicht. Anmeldung und Kurszugriff prüfen.',
        );
      if (page.course && page.course.id !== course.id)
        throw new Error('Dieser Ordner gehört zu einem anderen Kurs.');
      if (page.unrecognizedItems)
        throw new Error(
          'Einige Dateieinträge wurden nicht erkannt; Ausgangsbasis bleibt unverändert.',
        );
      const ownId = next.url.match(
        /goto\.php\/(crs|fold|sess|grp|exc|lm|htlm|webr)\/(\d+)/,
      );
      const parentIds = [
        ...new Set([
          ...next.parentIds,
          ...(ownId ? [`kit:${ownId[1]}:${ownId[2]}`] : []),
          ...(!ownId && externalInventoryId(next.url)
            ? [externalInventoryId(next.url)!]
            : []),
        ]),
      ].slice(-40);
      const foundLinks: NonNullable<
        z.infer<typeof inventoryPageReadSchema>['links']
      > = [];
      const nextPages: NonNullable<
        z.infer<typeof inventoryPageReadSchema>['nextPages']
      > = [];
      for (const link of page.links) {
        if (
          ![
            'file',
            'fold',
            'sess',
            'grp',
            'exc',
            'lm',
            'htlm',
            'webr',
            'page',
          ].includes(link.type) ||
          parentIds.includes(link.id)
        )
          continue;
        const incoming: InventoryEntry = inventoryEntrySchema.parse({
          id: link.id,
          type: link.type,
          title: link.title,
          url: link.url,
          parentIds,
          folderPath: next.folderPath,
          uploadedOn: link.uploadedOn,
          modifiedOn: link.modifiedOn ?? null,
        });
        const old = entries.get(incoming.id);
        foundLinks.push({
          id: incoming.id,
          type: incoming.type,
          title: incoming.title,
          url: incoming.url,
        });
        if (old)
          incoming.parentIds = [
            ...new Set([...old.parentIds, ...incoming.parentIds]),
          ].slice(-40);
        entries.set(incoming.id, incoming);
        if (
          link.type !== 'file' &&
          !visited.has(link.url) &&
          !deferred.some((q) => q.url === link.url) &&
          !state.queue.some((q) => q.url === link.url)
        )
          state.queue.push({
            url: link.url,
            parentIds,
            folderPath: [...next.folderPath, link.title].slice(-40),
            depth: next.depth + 1,
          });
      }
      for (const nav of page.navigation?.filter((n) => n.kind === 'next') ??
        []) {
        if (!inventoryPageUrlSchema.safeParse(nav.url).success) continue;
        nextPages.push({ url: nav.url, title: nav.title || 'Weitere Seite' });
        if (
          !visited.has(nav.url) &&
          !deferred.some((q) => q.url === nav.url) &&
          !state.queue.some((q) => q.url === nav.url)
        )
          state.queue.push({ ...next, url: nav.url, parentIds });
      }
      if (
        entries.size > 10000 ||
        new TextEncoder().encode(JSON.stringify([...entries.values()])).length >
          4_000_000
      )
        throw new Error(
          'Inventar überschreitet das Größenlimit; Ausgangsbasis bleibt unverändert.',
        );
      visited.add(next.url);
      state.pages.push({
        url: next.url,
        title: page.title,
        readAt: new Date(deps.now()).toISOString(),
        links: foundLinks,
        nextPages,
      });
      state.queue.shift();
      state.entries = [...entries.values()];
      state.visited = [...visited];
      state.updatedAt = deps.now();
      await deps.save({ ...state, queue: [...state.queue, ...deferred] });
    } catch (error) {
      warnings.push(safeDiagnostic(error));
      state.failure = {
        url: next.url,
        message: warnings.at(-1)!.slice(0, 1000),
      };
      if (error instanceof PageReadError) {
        backoffUntil = error.backoffUntil;
        stopped = error.stop;
      }
      next.error = state.failure.message;
      if (stopped || backoffUntil) break;
      deferred.push(next);
      state.queue.shift();
      state.updatedAt = deps.now();
      await deps.save({ ...state, queue: [...state.queue, ...deferred] });
    }
  }
  state.queue.push(...deferred);
  if (state.queue.length && !warnings.length)
    warnings.push(
      'Dateiprüfung wird beim nächsten Lauf fortgesetzt. Ausgangsbasis bleibt unverändert.',
    );
  state.warnings = [...new Set(warnings)]
    .slice(0, 100)
    .map((warning) => warning.slice(0, 1000));
  state.updatedAt = deps.now();
  return {
    checkpoint: state,
    complete: !state.queue.length && !warnings.length,
    warnings: state.warnings,
    backoffUntil,
    stopped,
  };
}

export function inventoryDetails(
  checkpoint: InventoryCheckpoint,
  complete = false,
) {
  return fileScanDetailsSchema.parse({
    courseSourceId: checkpoint.courseId,
    startedAt: new Date(checkpoint.startedAt).toISOString(),
    updatedAt: new Date(
      checkpoint.updatedAt ?? checkpoint.startedAt,
    ).toISOString(),
    complete,
    pages: checkpoint.visited.map(
      (url) =>
        checkpoint.pages?.find((page) => page.url === url) ?? {
          url,
          title:
            checkpoint.entries.find((entry) => entry.url === url)?.title ??
            'ILIAS-Seite',
          readAt: null,
        },
    ),
    pending: checkpoint.queue.map((item) => ({
      url: item.url,
      title: item.folderPath.at(-1) ?? 'Kursseite',
      ...(item.error ? { error: item.error } : {}),
    })),
    entries: checkpoint.entries,
    warnings: checkpoint.warnings ?? [],
    failure: checkpoint.failure ?? null,
  });
}
