// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import {
  fileCheckRequestSchema,
  inventoryPageUrlSchema,
} from '../packages/domain/src/index';
import { extractPage, type IliasLink } from '../packages/ilias/src/index';
import {
  readInventory,
  newInventoryCheckpoint,
  inventoryDetails,
} from '../packages/ilias/src/inventory';
import { CRAWL_LIMITS, PageReadError } from '../packages/ilias/src/crawl';

const root = 'https://ilias.studium.kit.edu/goto.php/';
const course: IliasLink = {
  id: 'kit:crs:100',
  type: 'crs',
  title: 'Kurs',
  url: root + 'crs/100',
  uploadedOn: null,
};
const page = (path: string, html: string) =>
  extractPage(
    new DOMParser().parseFromString('<h1>Kurs</h1>' + html, 'text/html'),
    root + path,
  );
const link = (type: string, id: number, title: string) =>
  `<h3 class="il_ContainerItemTitle"><a href="${root}${type}/${id}">${title}</a></h3>`;
function setup() {
  const pages = new Map([
    [
      course.url,
      page(
        'crs/100',
        link('fold', 101, 'Materialien') + link('fold', 102, 'Neu'),
      ),
    ],
    [
      root + 'fold/101',
      page(
        'fold/101',
        link('file', 1, 'Musterlösung.pdf') +
          link('file', 2, 'Anmeldung.pdf') +
          link('fold', 102, 'Neu'),
      ),
    ],
    [
      root + 'fold/102',
      page(
        'fold/102',
        link('file', 2, 'Anmeldung.pdf') +
          link('file', 3, 'Vorlesung.pdf') +
          link('fold', 101, 'Zurück'),
      ),
    ],
  ]);
  const readPage = vi.fn(async (url: string) => {
    const p = pages.get(url);
    if (!p) throw new Error('missing fixture');
    return p;
  });
  return {
    pages,
    readPage,
    save: vi.fn().mockResolvedValue(undefined),
    wait: vi.fn().mockResolvedValue(undefined),
    now: () => 1000,
  };
}
describe('parser-only file inventory', () => {
  it('never follows course membership actions disguised as pagination', async () => {
    const deps = setup();
    deps.pages.get(course.url)!.navigation = [
      {
        url: 'https://ilias.studium.kit.edu/ilias.php?cmd=leave&ref_id=100',
        title: 'Weiter',
        kind: 'next',
      },
    ];
    const result = await readInventory(
      course,
      newInventoryCheckpoint(course),
      deps,
    );
    expect(result.complete).toBe(true);
    expect(
      deps.readPage.mock.calls.some(([url]) => url.includes('cmd=leave')),
    ).toBe(false);
  });
  it('reports successful page reads separately from discovered files and pending branches', async () => {
    const deps = setup();
    const partial = await readInventory(
      course,
      newInventoryCheckpoint(course, 1000),
      deps,
      { ...CRAWL_LIMITS, maxPages: 1 },
    );
    const report = inventoryDetails(partial.checkpoint);
    expect(report.pages).toMatchObject([
      { url: course.url, title: 'Kurs', readAt: '1970-01-01T00:00:01.000Z' },
    ]);
    expect(report.pages[0]!.links?.map((link) => link.id)).toEqual([
      'kit:fold:101',
      'kit:fold:102',
    ]);
    expect(report.pending).toHaveLength(2);
    expect(
      report.entries.filter((entry) => entry.type === 'file'),
    ).toHaveLength(0);
    const finished = await readInventory(course, partial.checkpoint, deps);
    expect(inventoryDetails(finished.checkpoint, true)).toMatchObject({
      complete: true,
      pending: [],
      failure: null,
    });
    expect(finished.checkpoint.pages).toHaveLength(3);
  });
  it('rejects private session parameters and action links from page logs', () => {
    expect(inventoryPageUrlSchema.safeParse(root + 'fold/1').success).toBe(
      true,
    );
    expect(
      inventoryPageUrlSchema.safeParse(
        'https://ilias.studium.kit.edu/ilias.php?ref_id=1&rtoken=private',
      ).success,
    ).toBe(false);
    expect(
      inventoryPageUrlSchema.safeParse(
        'https://ilias.studium.kit.edu/ilias.php?ref_id=1&cmd=delete',
      ).success,
    ).toBe(false);
    expect(
      inventoryPageUrlSchema.safeParse(
        'https://example.com/fold/1?token=private',
      ).success,
    ).toBe(false);
  });
  it('keeps recognized file rows with unknown addresses incomplete', async () => {
    const deps = setup();
    deps.pages.set(
      course.url,
      page(
        'crs/100',
        '<article><img src="icon_file.svg" alt="Datei"><h3 class="il_ContainerItemTitle"><a href="/deliver.php/unknown">Material.pdf</a></h3></article>',
      ),
    );
    expect(
      (await readInventory(course, newInventoryCheckpoint(course), deps))
        .complete,
    ).toBe(false);
  });
  it('does not accept a redirect to a dashboard as an empty course', async () => {
    const deps = setup();
    deps.pages.set(course.url, {
      ...deps.pages.get(course.url)!,
      url: 'https://ilias.studium.kit.edu/',
      title: 'Dashboard',
      links: [],
    });
    const result = await readInventory(
      course,
      newInventoryCheckpoint(course),
      deps,
    );
    expect(result.complete).toBe(false);
    expect(result.warnings.join(' ')).toContain('nicht erreicht');
  });
  it('follows every folder, includes answers and administration, deduplicates files and stops cycles without downloading files', async () => {
    const deps = setup();
    const result = await readInventory(
      course,
      newInventoryCheckpoint(course),
      deps,
    );
    expect(result.complete).toBe(true);
    expect(
      result.checkpoint.entries
        .filter((e) => e.type === 'file')
        .map((e) => e.id)
        .sort(),
    ).toEqual(['kit:file:1', 'kit:file:2', 'kit:file:3']);
    expect(deps.readPage).toHaveBeenCalledTimes(3);
    expect(deps.save).toHaveBeenCalledTimes(3);
    expect(
      deps.readPage.mock.calls.every(([url]) => !url.includes('/file/')),
    ).toBe(true);
    expect(
      result.checkpoint.entries.find((e) => e.id === 'kit:file:2')!.parentIds,
    ).toEqual(
      expect.arrayContaining(['kit:crs:100', 'kit:fold:101', 'kit:fold:102']),
    );
  });
  it('persists a bounded crawl and resumes the remaining folders after restart', async () => {
    const deps = setup();
    const first = await readInventory(
      course,
      newInventoryCheckpoint(course),
      deps,
      { ...CRAWL_LIMITS, maxPages: 1 },
    );
    expect(first.complete).toBe(false);
    expect(first.checkpoint.queue).toHaveLength(2);
    const next = await readInventory(
      course,
      structuredClone(first.checkpoint),
      deps,
    );
    expect(next.complete).toBe(true);
    expect(
      deps.readPage.mock.calls.filter(([url]) => url === course.url),
    ).toHaveLength(1);
  });
  it('preserves failed branches and server pauses for a later attempt', async () => {
    const deps = setup();
    deps.readPage.mockRejectedValueOnce(
      new PageReadError('Bitte warten', 999999, true),
    );
    const failed = await readInventory(
      course,
      newInventoryCheckpoint(course),
      deps,
    );
    expect(failed).toMatchObject({ complete: false, backoffUntil: 999999 });
    expect(failed.checkpoint.queue[0]!.url).toBe(course.url);
    expect(
      (await readInventory(course, failed.checkpoint, deps)).complete,
    ).toBe(true);
  });
  it('keeps unknown rows and excessive folder depth incomplete', async () => {
    const deps = setup();
    deps.pages.set(course.url, {
      ...deps.pages.get(course.url)!,
      unrecognizedItems: 1,
    });
    expect(
      (await readInventory(course, newInventoryCheckpoint(course), deps))
        .complete,
    ).toBe(false);
    const checkpoint = newInventoryCheckpoint(course);
    checkpoint.queue[0]!.depth = 26;
    expect((await readInventory(course, checkpoint, deps)).complete).toBe(
      false,
    );
  });
  it('rejects mismatching addresses and duplicate source identities', () => {
    const request = {
      version: 1,
      accountId: crypto.randomUUID(),
      requestId: crypto.randomUUID(),
      courseSourceId: course.id,
      baseRevision: 0,
      complete: true,
      warnings: [],
      entries: [],
    };
    expect(fileCheckRequestSchema.safeParse(request).success).toBe(true);
    const entry = {
      id: 'kit:file:1',
      type: 'file',
      title: 'file',
      url: root + 'file/2',
      parentIds: [course.id],
      folderPath: [],
      uploadedOn: null,
      modifiedOn: null,
    };
    expect(
      fileCheckRequestSchema.safeParse({ ...request, entries: [entry] })
        .success,
    ).toBe(false);
    entry.url = root + 'file/1';
    expect(
      fileCheckRequestSchema.safeParse({ ...request, entries: [entry, entry] })
        .success,
    ).toBe(false);
  });
});
