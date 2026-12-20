// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  externalInventoryUrl,
  inventoryEntrySchema,
  type InventoryEntry,
} from '../packages/domain/src/index';
import { extractInventoryPage } from '../packages/ilias/src/inventory-page';
import {
  newInventoryCheckpoint,
  readInventory,
  inventoryDetails,
  INVENTORY_LIMITS,
} from '../packages/ilias/src/inventory';
import { type IliasLink, type PageSnapshot } from '../packages/ilias/src/index';

const course: IliasLink = {
  id: 'kit:crs:100',
  type: 'crs',
  title: 'Kurs',
  url: 'https://ilias.studium.kit.edu/goto.php/crs/100',
  uploadedOn: null,
};
const parse = (url: string, html: string) =>
  extractInventoryPage(new DOMParser().parseFromString(html, 'text/html'), url);
const native = (type: string, id: number): IliasLink => ({
  id: `kit:${type}:${id}`,
  type,
  title: `${type} ${id}`,
  url: `https://ilias.studium.kit.edu/goto.php/${type}/${id}`,
  uploadedOn: null,
});
const page = (url: string, links: IliasLink[]): PageSnapshot => ({
  url,
  title: 'Material',
  links,
  course: null,
  category: null,
  warnings: [],
});
function deps(pages: Map<string, PageSnapshot>) {
  let clock = 1000;
  return {
    readPage: vi.fn(async (url: string) => {
      const p = pages.get(url);
      if (!p) throw new Error('Kein Zugriff');
      return p;
    }),
    save: vi.fn().mockResolvedValue(undefined),
    wait: async (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  };
}

describe('external document inventories', () => {
  it('does not establish an empty baseline after an external redirect leaves the expected course page', async () => {
    const url = 'https://github.com/uni/course';
    const root = parse(
      course.url,
      `<main><a href="${url}">Repository</a></main>`,
    );
    const d = deps(
      new Map([
        [course.url, root],
        [url, page('https://github.com/another/repository', [])],
      ]),
    );
    const result = await readInventory(
      course,
      newInventoryCheckpoint(course, 1000),
      d,
    );
    expect(result.complete).toBe(false);
    expect(result.checkpoint.queue[0]!.url).toBe(url);
    expect(result.checkpoint.failure!.message).toContain('nicht erreicht');
  });
  it('finds inline ILIAS documents, external course pages and embedded files without menu links', () => {
    const result = parse(
      course.url,
      '<main id="il_center_col"><a href="https://github.com/uni/course">Repository</a><a href="/goto.php/file/9">Skript</a><iframe title="Aufgaben" src="https://course.example/material/sheet.pdf"></iframe><footer><a href="https://privacy.example/">Datenschutz</a></footer></main>',
    );
    expect(result.links.map((item) => [item.type, item.title])).toEqual(
      expect.arrayContaining([
        ['page', 'Repository'],
        ['file', 'Skript'],
        ['file', 'Aufgaben'],
      ]),
    );
    expect(result.links.some((item) => item.url.includes('privacy'))).toBe(
      false,
    );
  });
  it('follows GitHub trees and lists PDF/notebook/code files without leaving the repository', () => {
    const result = parse(
      'https://github.com/uni/course/tree/main',
      '<main><a href="/uni/course/tree/main/slides">slides</a><a href="/uni/course/blob/main/01.pdf?raw=true#page=1">01.pdf</a><a href="/uni/course/blob/main/02.ipynb">02.ipynb</a><a href="/uni/course/blob/main/README.md">README</a><a href="/uni/course/issues">Issues</a><a href="/another/project">Another project</a></main>',
    );
    expect(result.links.map((item) => item.type)).toEqual([
      'page',
      'file',
      'file',
      'page',
    ]);
    expect(result.links[1]!.url).toBe(
      'https://github.com/uni/course/blob/main/01.pdf',
    );
    expect(result.links.some((item) => /issues|another/.test(item.url))).toBe(
      false,
    );
  });
  it('resolves relative documents and deduplicates fragments/tracking parameters', () => {
    const result = parse(
      'https://course.example/teaching/ai/index.html',
      '<main><a href="slides/01.pdf#p1">Folien</a><a href="slides/01.pdf?utm_source=x">Folien erneut</a><a href="weeks/">Wochen</a><a href="/unrelated/">Unrelated</a></main>',
    );
    expect(result.links.map((item) => item.url)).toEqual([
      'https://course.example/teaching/ai/slides/01.pdf',
      'https://course.example/teaching/ai/weeks/',
    ]);
  });
  it.each([
    'http://127.0.0.1/file.pdf',
    'http://localhost/file.pdf',
    'https://site.local/file.pdf',
    'https://user:pass@course.example/file.pdf',
    'https://course.example/file.pdf?token=private',
    'https://course.example/logout',
    'javascript:alert(1)',
    'https://*.example/file.pdf',
  ])('rejects unsafe or private addresses: %s', (url) => {
    expect(externalInventoryUrl(url)).toBeNull();
  });
  it('validates stable external identities and rejects mismatching or signed URLs', () => {
    const url = 'https://course.example/01.pdf';
    const entry = {
      id: `web:${url}`,
      type: 'file',
      title: '01.pdf',
      url,
      parentIds: [course.id, 'web:https://course.example/slides/'],
      folderPath: ['Folien'],
      uploadedOn: null,
      modifiedOn: null,
    };
    expect(inventoryEntrySchema.parse(entry)).toMatchObject(entry);
    expect(
      inventoryEntrySchema.safeParse({
        ...entry,
        id: 'web:https://course.example/02.pdf',
      }).success,
    ).toBe(false);
  });
  it('reaches documents after twelve nested folders with their full ancestry intact', async () => {
    const pages = new Map<string, PageSnapshot>();
    const links = [
      course,
      ...Array.from({ length: 12 }, (_, i) => native('fold', i + 1)),
      native('file', 1000),
    ];
    for (let i = 0; i < links.length - 1; i++)
      pages.set(links[i]!.url, page(links[i]!.url, [links[i + 1]!]));
    const d = deps(pages);
    const result = await readInventory(
      course,
      newInventoryCheckpoint(course, 1000),
      d,
    );
    expect(result.complete).toBe(true);
    const file = result.checkpoint.entries.find(
      (item) => item.type === 'file',
    )!;
    expect(file.parentIds).toHaveLength(13);
    expect(file.folderPath).toHaveLength(12);
    expect(d.readPage).toHaveBeenCalledTimes(13);
  });
  it('continues beyond the former sixty-page/150-second limit', async () => {
    const folders = Array.from({ length: 80 }, (_, i) => native('fold', i + 1));
    const pages = new Map([
      [course.url, page(course.url, folders)],
      ...folders.map(
        (item) =>
          [
            item.url,
            page(item.url, [
              native('file', 1000 + Number(item.id.split(':')[2])),
            ]),
          ] as [string, PageSnapshot],
      ),
    ]);
    const d = deps(pages);
    const result = await readInventory(
      course,
      newInventoryCheckpoint(course, 1000),
      d,
    );
    expect(result.complete).toBe(true);
    expect(result.checkpoint.pages).toHaveLength(81);
    expect(
      result.checkpoint.entries.filter((item) => item.type === 'file'),
    ).toHaveLength(80);
    expect(d.now()).toBeGreaterThan(150000);
  });
  it('keeps failed external branches while reading others and resumes them without losing observations', async () => {
    const root = parse(
      course.url,
      '<main><a href="https://course.example/slides/">Vorlesungen</a><a href="https://course.example/exercises/">Übungen</a></main>',
    );
    const pages = new Map([
      [course.url, root],
      [
        'https://course.example/exercises/',
        parse(
          'https://course.example/exercises/',
          '<main><a href="01.pdf">Übung 1</a></main>',
        ),
      ],
    ]);
    const d = deps(pages);
    const first = await readInventory(
      course,
      newInventoryCheckpoint(course, 1000),
      d,
    );
    expect(first.complete).toBe(false);
    expect(
      first.checkpoint.entries.some((entry) =>
        entry.url.endsWith('/exercises/01.pdf'),
      ),
    ).toBe(true);
    expect(inventoryDetails(first.checkpoint).pending[0]).toMatchObject({
      url: 'https://course.example/slides/',
      error: 'Kein Zugriff',
    });
    expect(d.save.mock.calls.at(-1)![0].queue).toHaveLength(1);
    pages.set(
      'https://course.example/slides/',
      parse(
        'https://course.example/slides/',
        '<main><a href="01.pdf">Vorlesung 1</a></main>',
      ),
    );
    const next = await readInventory(course, first.checkpoint, d);
    expect(next.complete).toBe(true);
    expect(
      next.checkpoint.entries.filter(
        (entry: InventoryEntry) => entry.type === 'file',
      ),
    ).toHaveLength(2);
  });
  it('preserves pending depth-limited branches without hiding reachable siblings', async () => {
    const d = deps(
      new Map([
        [course.url, page(course.url, [native('fold', 1), native('file', 2)])],
      ]),
    );
    const result = await readInventory(
      course,
      newInventoryCheckpoint(course, 1000),
      d,
      { ...INVENTORY_LIMITS, maxDepth: 0 },
    );
    expect(result.complete).toBe(false);
    expect(
      result.checkpoint.entries.some((entry) => entry.id === 'kit:file:2'),
    ).toBe(true);
    expect(result.checkpoint.queue[0]!.error).toContain('Ordnertiefe');
  });
});
