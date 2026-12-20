import { describe, expect, it } from 'vitest';
import {
  inventoryChildren,
  inventoryBreadcrumbs,
  fileScanDetailsSchema,
  type InventoryEntry,
} from '../packages/domain/src/index';
const root = {
  id: 'kit:crs:100',
  title: 'Kurs',
  url: 'https://ilias.studium.kit.edu/goto.php/crs/100',
};
function entry(
  type: 'fold' | 'file',
  id: number,
  title: string,
  parents: string[],
): InventoryEntry {
  return {
    id: `kit:${type}:${id}`,
    title,
    url: `https://ilias.studium.kit.edu/goto.php/${type}/${id}`,
    type,
    parentIds: parents,
    folderPath: [],
    uploadedOn: null,
    modifiedOn: null,
  };
}
const a = entry('fold', 1, 'Vorlesungen', [root.id]);
const b = entry('fold', 2, 'Kapitel', [root.id, a.id]);
const file = entry('file', 3, 'Folien.pdf', [root.id, a.id, b.id]);
const entries = [a, b, file];
const address = ({ id, title, type, url }: InventoryEntry) => ({
  id,
  title,
  type,
  url,
});
const page = (url: string, title: string, links: InventoryEntry[]) => ({
  url,
  title,
  readAt: '2026-10-31T10:00:00Z',
  links: links.map(address),
  nextPages: [],
});
function report() {
  return fileScanDetailsSchema.parse({
    courseSourceId: root.id,
    startedAt: '2026-10-31T10:00:00Z',
    updatedAt: '2026-10-31T10:01:00Z',
    complete: true,
    entries,
    pending: [],
    warnings: [],
    failure: null,
    pages: [
      page(root.url, root.title, [a]),
      page(a.url, a.title, [b]),
      page(b.url, b.title, [file]),
    ],
  });
}

describe('browsing recorded inventory links', () => {
  it('shows direct children at each level without flattening descendants', () => {
    const scan = report();
    expect(
      inventoryChildren(root, entries, scan, root.url).links.map(
        (item) => item.title,
      ),
    ).toEqual(['Vorlesungen']);
    expect(
      inventoryChildren(root, entries, scan, a.url).links.map(
        (item) => item.title,
      ),
    ).toEqual(['Kapitel']);
    expect(
      inventoryChildren(root, entries, scan, b.url).links.map(
        (item) => item.title,
      ),
    ).toEqual(['Folien.pdf']);
    expect(
      inventoryBreadcrumbs(root, entries, scan, b).map((item) => item.title),
    ).toEqual(['Kurs', 'Vorlesungen', 'Kapitel']);
  });
  it('keeps links shared across pages visible in every observed location', () => {
    const scan = report();
    scan.pages[1]!.links!.push(address(file));
    expect(
      inventoryChildren(root, entries, scan, a.url).links.map(
        (item) => item.title,
      ),
    ).toEqual(['Kapitel', 'Folien.pdf']);
    expect(
      inventoryChildren(root, entries, scan, b.url).links.map(
        (item) => item.title,
      ),
    ).toEqual(['Folien.pdf']);
  });
  it('reconstructs older inventories using only immediate stored parents', () => {
    const older = inventoryChildren(root, entries, null, root.url);
    expect(older.exact).toBe(false);
    expect(older.links.map((item) => item.title)).toEqual(['Vorlesungen']);
    expect(
      inventoryChildren(root, entries, null, a.url).links.map(
        (item) => item.title,
      ),
    ).toEqual(['Kapitel']);
    expect(
      inventoryBreadcrumbs(root, entries, null, b).map((item) => item.title),
    ).toEqual(['Kurs', 'Vorlesungen', 'Kapitel']);
  });
  it('distinguishes an unread folder from a page read and confirmed empty', () => {
    const scan = report();
    scan.pages = scan.pages.slice(0, 1);
    scan.pending = [{ url: a.url, title: a.title }];
    const unread = inventoryChildren(root, entries, scan, a.url);
    expect(unread).toMatchObject({ exact: false, page: null, links: [] });
    scan.pages.push(page(a.url, a.title, []));
    expect(inventoryChildren(root, entries, scan, a.url)).toMatchObject({
      exact: true,
      links: [],
    });
  });
  it('allows recorded pagination links to be opened and bounds cycles in breadcrumbs', () => {
    const scan = report();
    const next = 'https://ilias.studium.kit.edu/ilias.php?ref_id=1&page=2';
    scan.pages[1]!.nextPages = [{ url: next, title: 'Seite 2' }];
    scan.pages.push(page(next, 'Seite 2', [file]));
    scan.pages[2]!.links!.push(address(a));
    expect(
      inventoryChildren(root, entries, scan, a.url).links.at(-1),
    ).toMatchObject({ type: 'page', url: next });
    expect(
      inventoryBreadcrumbs(root, entries, scan, {
        url: next,
        title: 'Seite 2',
      }).map((item) => item.title),
    ).toEqual(['Kurs', 'Vorlesungen', 'Seite 2']);
    expect(inventoryBreadcrumbs(root, entries, scan, b)).toHaveLength(3);
  });
});
