// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import {
  extractFavoritePage,
  extractPage,
  KIT_ORIGIN,
} from '../packages/ilias/src/index';
import { snapshotsToBatch, crawlPages } from '../packages/ilias/src/crawl';
import {
  materialSourcesSchema,
  materialCountPending,
  emptyMaterialSources,
  DISCOVERY_KINDS,
  normalizeMaterialUrl,
  suggestedMaterialFolder,
  emptyWorkspace,
  synchronizeDocuments,
  DEFAULT_SYNC_RULES,
  isSolutionDocument,
} from '../packages/domain/src/index';
const fixture = (name: string) =>
  new DOMParser().parseFromString(
    readFileSync(`tests/fixtures/${name}`, 'utf8'),
    'text/html',
  );
const url = (type: string, id: number) =>
  `${KIT_ORIGIN}/goto.php/${type}/${id}`;
describe('supplied KIT dashboard and course layout', () => {
  it('uses actual numbered favourite titles and ignores help, mail, dialogs and misleading metadata', () => {
    const page = extractFavoritePage(
      fixture('kit-dashboard-2026-10-sanitized.html'),
      KIT_ORIGIN + '/ilias.php?baseClass=ilDashboardGUI',
    );
    expect(page.favoritesFound).toBe(true);
    expect(page.links.map((link) => [link.title, link.url])).toEqual([
      [
        '2400158 – Grundlagen der künstlichen Intelligenz - WS26/27',
        url('crs', 3048000),
      ],
      ['2424030 – Programmierparadigmen', url('crs', 3065553)],
    ]);
  });
  it('finds the named folders even when an earlier inline link says hier', async () => {
    const page = extractPage(
      fixture('kit-course-2026-10-sanitized.html'),
      KIT_ORIGIN +
        '/ilias.php?baseClass=ilrepositorygui&cmdClass=ilObjCourseGUI&ref_id=3048000',
    );
    expect(page.course?.title).toBe(
      '2400158 – Grundlagen der künstlichen Intelligenz - WS26/27',
    );
    expect(
      page.links
        .filter((link) => link.type !== 'crs')
        .map((link) => link.title),
    ).toEqual(['Altklausuren', 'Vorlesungsfolien', 'Übungen']);
    const batch = snapshotsToBatch([page], '2026-10-29T12:00:00Z', true);
    const folders = batch.courses[0]!.folders!;
    expect(suggestedMaterialFolder(folders, 'lectures')?.url).toBe(
      url('fold', 3048026),
    );
    expect(suggestedMaterialFolder(folders, 'exercises')?.url).toBe(
      url('fold', 3048027),
    );
    const read: string[] = [];
    const course = page.course!;
    const result = await crawlPages(
      { ...page, course: null, links: [] },
      [{ url: course.url, course, path: [] }],
      {
        readPage: async (address) => {
          read.push(address);
          return address === course.url
            ? structuredClone(page)
            : { ...page, course: null, links: [] };
        },
        wait: async () => {},
        now: () => 1,
        cache: {},
      },
    );
    expect(read).toEqual([
      course.url,
      url('fold', 2880638),
      url('fold', 3048026),
      url('fold', 3048027),
    ]);
    expect(result.complete).toBe(true);
    expect(result.pages.at(-1)?.folderIds).toContain('kit:fold:3048027');
  });
});
describe('saved material source validation and grouping', () => {
  it('uses a manual total in both overview screens even while source discovery is unresolved', () => {
    const sources = materialSourcesSchema.parse({
      ...emptyMaterialSources(),
      discovery: {
        version: 1,
        modelId: 'fixture-model',
        checkedAt: '2026-11-01T12:00:00Z',
        sources: Object.fromEntries(
          DISCOVERY_KINDS.map((kind) => [
            kind,
            { status: 'unknown', links: [] },
          ]),
        ),
      },
    });
    expect(materialCountPending(sources, 'lectures')).toBe(true);
    expect(materialCountPending(sources, 'lectures', 12)).toBe(false);
    expect(materialCountPending(sources, 'lectures', 0)).toBe(false);
  });
  it.each([
    'Lösung 1.pdf',
    'Musterlösung.pdf',
    'Musterloesungen_2.pdf',
    'Loesungsskizze.pdf',
    'blatt01_lsg.pdf',
    'sheet_01_sol.pdf',
    'Solutions 1.pdf',
    'answer_key.pdf',
  ])('excludes answer file %s', (title) => {
    expect(isSolutionDocument({ title })).toBe(true);
  });
  it.each([
    'Resolution.pdf',
    'Problemlösung durch Suche.pdf',
    'Vorlesung 1.pdf',
    'Übung 1.ipynb',
  ])('retains study material %s', (title) => {
    expect(isSolutionDocument({ title })).toBe(false);
  });
  it('excludes files under nested solution folders, including generically named worksheets', () => {
    expect(
      isSolutionDocument({
        title: 'Übung 1.ipynb',
        folderPath: ['Übungen', 'Musterlösungen', 'Woche 1'],
      }),
    ).toBe(true);
  });
  it('normalizes ordinary page links and rejects external and write-action links', () => {
    expect(
      normalizeMaterialUrl(
        `${KIT_ORIGIN}/ilias.php?baseClass=ilrepositorygui&cmdClass=ilObjFolderGUI&cmd=view&ref_id=42`,
      ),
    ).toBe(url('fold', 42));
    for (const value of [
      'https://example.com/goto.php/fold/42',
      `${KIT_ORIGIN}/ilias.php?baseClass=ilrepositorygui&cmd=leave&ref_id=42`,
      `${KIT_ORIGIN}/goto.php/file/42`,
      `${KIT_ORIGIN}/goto.php/fold/42?cmd=delete`,
    ])
      expect(normalizeMaterialUrl(value)).toBeNull();
    expect(
      materialSourcesSchema.safeParse({
        lectures: { status: 'confirmed', url: null },
        exercises: { status: 'none', url: null },
      }).success,
    ).toBe(false);
  });
  it.each([
    ['Lösung 02.pdf', 'Übungsblatt 02.pdf'],
    ['Musterlösung – Suchalgorithmen.pdf', 'Übung – Suchalgorithmen.ipynb'],
    ['solutions_3.pdf', 'worksheet_3.ipynb'],
  ])(
    'counts %s and %s as one exercise, independent of arrival order',
    (solution, sheet) => {
      const documents = [solution, sheet].map((title, i) => ({
        id: `kit:file:${i + 1}`,
        title,
        url: url('file', i + 1),
        objectType: 'file',
        objectId: null,
        documentId: null,
        folderPath: ['Übungen'],
        folderIds: ['kit:crs:100', 'kit:fold:102'],
        format: 'pdf',
        description: '',
        uploadedOn: null,
        modifiedOn: null,
        detectedAt: '2026-10-29T12:00:00Z',
      }));
      const result = synchronizeDocuments({
        workspace: emptyWorkspace(),
        existing: [],
        states: [
          {
            sourceId: 'kit:crs:100',
            selected: true,
            courseId: null,
            baseline: false,
            materialSources: {
              lectures: { status: 'none', url: null },
              exercises: { status: 'confirmed', url: url('fold', 102) },
            },
          },
        ],
        rules: DEFAULT_SYNC_RULES,
        batch: {
          version: 2,
          sourceKey: 'browser',
          checkedAt: '2026-10-29T12:00:00Z',
          courses: [
            {
              id: 'kit:crs:100',
              title: 'Test',
              url: url('crs', 100),
              complete: true,
              warnings: [],
              documents,
            },
          ],
        },
      });
      expect(result.documents).toHaveLength(2);
      expect(result.documents.find((d) => d.title === solution)).toMatchObject({
        taskId: null,
        relevant: false,
      });
      expect(
        result.workspace.courses[0]!.items.filter((item) => item.relevant),
      ).toHaveLength(1);
      expect(result.workspace.courses[0]!.items[0]!.title).toBe(sheet);
    },
  );
});
