// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  extractPage,
  KIT_ORIGIN,
  type IliasLink,
} from '../packages/ilias/src/index';
import { crawlPages, snapshotsToBatch } from '../packages/ilias/src/crawl';
import { createSourceDiscovery } from '../apps/extension/src/source-discovery';
import {
  DISCOVERY_KINDS,
  discoveryModelInput,
  parseSourcePlan,
  emptyMaterialSources,
  emptyWorkspace,
  synchronizeDocuments,
  materialSummary,
  DEFAULT_SYNC_RULES,
  classifyDocument,
  type DiscoveryPage,
  type SourcePlan,
} from '../packages/domain/src/index';
const url = (type: string, id: number) =>
  `${KIT_ORIGIN}/goto.php/${type}/${id}`;
const course: IliasLink = {
  id: 'kit:crs:100',
  type: 'crs',
  title: '2400158 – Kurs',
  url: url('crs', 100),
  uploadedOn: null,
};
function page(html: string, address = course.url) {
  return extractPage(
    new DOMParser().parseFromString(
      `<main><h1>${course.title}</h1>${html}</main>`,
      'text/html',
    ),
    address,
  );
}
function plan(
  found: Partial<Record<(typeof DISCOVERY_KINDS)[number], string[]>> = {},
  inspect: string[] = [],
  unknown = false,
  destination: SourcePlan['destination'] = { status: 'navigate', kinds: [] },
): SourcePlan {
  return {
    destination,
    sources: Object.fromEntries(
      DISCOVERY_KINDS.map((kind) => [
        kind,
        {
          status: found[kind]?.length
            ? 'found'
            : unknown
              ? 'unknown'
              : 'not_present',
          keys: found[kind] ?? [],
        },
      ]),
    ) as SourcePlan['sources'],
    inspect,
  };
}
function verifiedPlan(input: DiscoveryPage): SourcePlan {
  const kinds = input.requestedKinds ?? [];
  const material = input.links.some(
    (link) => link.type === 'document' || link.id.startsWith('kit:sess:'),
  );
  return plan(
    {},
    input.links.flatMap((link, index) =>
      link.type === 'container' ? ['link-' + index] : [],
    ),
    false,
    {
      status: material && kinds.length ? 'materials' : 'navigate',
      kinds: material ? kinds : [],
    },
  );
}
async function scan(
  pages: Map<string, ReturnType<typeof page>>,
  discover: (input: DiscoveryPage) => Promise<SourcePlan>,
  invalidate?: (input: DiscoveryPage) => Promise<void>,
) {
  const source = createSourceDiscovery({
    modelId: 'fixture-model',
    discover,
    invalidate,
  });
  const read = vi.fn(async (address: string) => {
    const current = pages.get(address);
    if (!current) throw new Error('Unreadable folder');
    return structuredClone(current);
  });
  const result = await crawlPages(
    { ...page(''), course: null },
    [{ url: course.url, course, path: [] }],
    {
      readPage: read,
      cache: {},
      wait: async () => {},
      now: () => 1,
      chooseLinks: source.chooseLinks,
    },
  );
  const batch = source.apply(
    snapshotsToBatch(result.pages, '2026-10-30T12:00:00Z', result.complete),
    result.complete,
    result.pages,
  );
  const merged = synchronizeDocuments({
    workspace: emptyWorkspace(),
    batch,
    existing: [],
    states: [
      {
        sourceId: course.id,
        selected: true,
        courseId: null,
        baseline: false,
        materialSources: {
          ...emptyMaterialSources(),
          discovery: batch.courses[0]!.sourceDiscovery,
        },
      },
    ],
    rules: DEFAULT_SYNC_RULES,
  });
  return { read, result, batch, merged };
}
describe('local source discovery before deterministic counting', () => {
  it('verifies each hop and counts only the final material destination rather than an intermediate page', async () => {
    const discover = vi.fn(async (input: DiscoveryPage) => {
      if (input.stage === 'course') return plan({ lectures: ['link-0'] });
      if (input.links.some((link) => link.title === 'Next'))
        return plan({}, ['link-1']);
      if (input.links[0]?.type === 'container')
        return plan({ lectures: ['link-0'] });
      return verifiedPlan(input);
    });
    const result = await scan(
      new Map([
        [course.url, page(`<a href="${url('fold', 101)}">Lectures</a>`)],
        [
          url('fold', 101),
          page(
            `<a href="${url('file', 90)}">Vorlesung 0.pdf</a><a href="${url('fold', 102)}">Next</a>`,
            url('fold', 101),
          ),
        ],
        [
          url('fold', 102),
          page(
            `<a href="${url('fold', 103)}">Actual content</a>`,
            url('fold', 102),
          ),
        ],
        [
          url('fold', 103),
          page(
            `<a href="${url('file', 1)}">Kapitel 1.pdf</a>`,
            url('fold', 103),
          ),
        ],
      ]),
      discover,
    );
    expect(discover).toHaveBeenCalledTimes(4);
    expect(
      discover.mock.calls
        .slice(1)
        .every(
          ([input]) =>
            input.stage === 'destination' &&
            input.requestedKinds?.includes('lectures'),
        ),
    ).toBe(true);
    expect(
      result.batch.courses[0]!.sourceDiscovery!.sources.lectures.links.map(
        (link) => link.id,
      ),
    ).toEqual(['kit:fold:103']);
    expect(result.batch.courses[0]!.documents.map((doc) => doc.id)).toEqual([
      'kit:file:1',
    ]);
    expect(
      materialSummary(
        result.merged.workspace.courses[0]!,
        result.merged.documents,
      ).counts.lectures,
    ).toBe(1);
  });
  it('stops a repeated navigation cycle, invalidates its cached assessment and reports unresolved instead of absence', async () => {
    const invalidate = vi.fn(async () => {});
    const result = await scan(
      new Map([
        [course.url, page(`<a href="${url('fold', 101)}">Lectures</a>`)],
        [
          url('fold', 101),
          page(`<a href="${url('fold', 102)}">Next</a>`, url('fold', 101)),
        ],
        [
          url('fold', 102),
          page(`<a href="${url('fold', 101)}">Back</a>`, url('fold', 102)),
        ],
      ]),
      async (input) =>
        input.stage === 'course'
          ? plan({ lectures: ['link-0'] })
          : plan({}, ['link-0']),
      invalidate,
    );
    expect(result.read).toHaveBeenCalledTimes(3);
    expect(result.batch.courses[0]!.complete).toBe(false);
    expect(
      result.batch.courses[0]!.sourceDiscovery!.sources.lectures.status,
    ).toBe('unknown');
    expect(result.batch.courses[0]!.warnings.join(' ')).toContain(
      'Navigationsschleife',
    );
    expect(invalidate).toHaveBeenCalledOnce();
  });
  it('does not count an unconfirmed dead end even if its attachment name looks like learning material', async () => {
    const result = await scan(
      new Map([
        [course.url, page(`<a href="${url('fold', 101)}">Lectures</a>`)],
        [
          url('fold', 101),
          page(
            `<a href="${url('file', 1)}">Vorlesung 1.pdf</a>`,
            url('fold', 101),
          ),
        ],
      ]),
      async (input) =>
        input.stage === 'course'
          ? plan({ lectures: ['link-0'] })
          : plan({}, [], true, { status: 'unknown', kinds: [] }),
    );
    expect(result.batch.courses[0]!.complete).toBe(false);
    expect(result.batch.courses[0]!.documents).toHaveLength(0);
    expect(
      result.batch.courses[0]!.sourceDiscovery!.sources.lectures.status,
    ).toBe('unknown');
  });
  it('requires actual item evidence and continues past a wrongly confirmed folder wrapper', async () => {
    const result = await scan(
      new Map([
        [course.url, page(`<a href="${url('fold', 101)}">Lectures</a>`)],
        [
          url('fold', 101),
          page(`<a href="${url('fold', 102)}">Content</a>`, url('fold', 101)),
        ],
        [
          url('fold', 102),
          page(
            `<a href="${url('file', 1)}">Kapitel 1.pdf</a>`,
            url('fold', 102),
          ),
        ],
      ]),
      async (input) =>
        input.stage === 'course'
          ? plan({ lectures: ['link-0'] })
          : input.links[0]?.type === 'container'
            ? plan({ lectures: ['link-0'] }, [], false, {
                status: 'materials',
                kinds: ['lectures'],
              })
            : verifiedPlan(input),
    );
    expect(result.batch.courses[0]!.complete).toBe(true);
    expect(
      result.batch.courses[0]!.sourceDiscovery!.sources.lectures.links.map(
        (link) => link.id,
      ),
    ).toEqual(['kit:fold:102']);
  });
  it('respects the traversal depth limit when the model continually requests another page', async () => {
    const pages = new Map([
      [course.url, page(`<a href="${url('fold', 101)}">Lectures</a>`)],
    ]);
    for (let id = 101; id < 112; id++)
      pages.set(
        url('fold', id),
        page(`<a href="${url('fold', id + 1)}">Continue</a>`, url('fold', id)),
      );
    const result = await scan(pages, async (input) =>
      input.stage === 'course'
        ? plan({ lectures: ['link-0'] })
        : plan({}, ['link-0']),
    );
    expect(result.read).toHaveBeenCalledTimes(8);
    expect(result.batch.courses[0]!.complete).toBe(false);
    expect(
      result.batch.courses[0]!.sourceDiscovery!.sources.lectures.status,
    ).toBe('unknown');
  });
  it('accepts confirmed course-page material and explicitly empty destinations without requiring another link', async () => {
    const direct = await scan(
      new Map([
        [course.url, page(`<a href="${url('file', 1)}">Kapitel 1.pdf</a>`)],
      ]),
      async () =>
        plan({}, [], false, { status: 'materials', kinds: ['lectures'] }),
    );
    expect(direct.read).toHaveBeenCalledOnce();
    expect(
      materialSummary(
        direct.merged.workspace.courses[0]!,
        direct.merged.documents,
      ).counts.lectures,
    ).toBe(1);
    const empty = await scan(
      new Map([
        [course.url, page(`<a href="${url('fold', 101)}">Lectures</a>`)],
        [
          url('fold', 101),
          page('<p>Keine Dateien vorhanden.</p>', url('fold', 101)),
        ],
      ]),
      async (input) =>
        input.stage === 'course'
          ? plan({ lectures: ['link-0'] })
          : plan({}, [], false, { status: 'materials', kinds: ['lectures'] }),
    );
    expect(empty.batch.courses[0]!.complete).toBe(true);
    expect(
      empty.batch.courses[0]!.sourceDiscovery!.sources.lectures,
    ).toMatchObject({ status: 'found', counted: true });
    expect(empty.batch.courses[0]!.documents).toHaveLength(0);
  });
  it('extracts observed links and context without depending on known material names or accepting actions', () => {
    const html = `<header><a href="${url('fold', 999)}">Help</a></header>
      <article>Read this weekly. <a href="ilias.php?baseClass=ilrepositorygui&ref_id=101">Bereich A</a></article>
      <a href="${url('fold', 102)}?cmd=delete">Delete</a><a href="javascript:alert(1)">Bad</a>
      <dialog><a href="${url('fold', 103)}">Secret</a></dialog>`;
    const input = page(html).materialDiscovery!;
    expect(input.links).toHaveLength(1);
    expect(input.links[0]).toMatchObject({
      id: 'kit:fold:101',
      title: 'Bereich A',
      type: 'container',
    });
    expect(input.links[0]!.description).toContain('Read this weekly');
    const prompt = discoveryModelInput({
      ...input,
      context: 'user@example.com https://private.test/token',
    });
    expect(JSON.stringify(prompt)).not.toMatch(
      /user@example|private\.test|https:\/\/ilias/,
    );
  });
  it('rejects invented or duplicate model links, and cannot turn truncated pages into absence', () => {
    const input = page(
      `<a href="${url('fold', 101)}">A</a>`,
    ).materialDiscovery!;
    expect(() =>
      parseSourcePlan(JSON.stringify(plan({ lectures: ['link-99'] })), input),
    ).toThrow('unbekannten');
    expect(() =>
      parseSourcePlan(
        JSON.stringify(plan({ lectures: ['link-0', 'link-0'] })),
        input,
      ),
    ).toThrow('doppelten');
    expect(
      parseSourcePlan(JSON.stringify(plan()), { ...input, truncated: true })
        .sources.lectures.status,
    ).toBe('unknown');
    expect(() =>
      parseSourcePlan(
        JSON.stringify({ ...plan(), inspect: ['link-4'] }),
        input,
      ),
    ).toThrow();
  });
  it('uses the LLM-selected unfamiliar source, ignores unrelated folders, excludes answers and groups alternate formats', async () => {
    const discovered = vi.fn(async (input: DiscoveryPage) =>
      input.stage === 'course'
        ? plan({ lectures: ['link-0'], worksheets: ['link-1'] })
        : verifiedPlan(input),
    );
    const result = await scan(
      new Map([
        [
          course.url,
          page(
            `<a href="${url('fold', 101)}">Bereich A</a><a href="${url('fold', 102)}">Bereich B</a><a href="${url('fold', 999)}">Archive</a>`,
          ),
        ],
        [
          url('fold', 101),
          page(
            `<a href="${url('file', 1)}">Kapitel 1.pdf</a><a href="${url('file', 2)}">Kapitel 1.pptx</a><a href="${url('file', 3)}">Musterlösung 1.pdf</a>`,
            url('fold', 101),
          ),
        ],
        [
          url('fold', 102),
          page(
            `<a href="${url('file', 4)}">Serie 1.pdf</a><a href="${url('file', 5)}">Serie 2.pdf</a><a href="${url('fold', 103)}">Lösungen</a>`,
            url('fold', 102),
          ),
        ],
      ]),
      discovered,
    );
    expect(discovered).toHaveBeenCalledTimes(3);
    expect(result.read.mock.calls.map((call) => call[0])).toEqual([
      course.url,
      url('fold', 101),
      url('fold', 102),
    ]);
    expect(
      result.batch.courses[0]!.sourceDiscovery!.sources.tutorials.status,
    ).toBe('not_present');
    expect(
      materialSummary(
        result.merged.workspace.courses[0]!,
        result.merged.documents,
      ).counts,
    ).toEqual({
      lectures: 1,
      exercises: 0,
      worksheets: 2,
      tutorials: 0,
      tutorialSheets: 0,
    });
    expect(
      result.merged.documents.find((d) => d.id === 'kit:file:3'),
    ).toMatchObject({ relevant: false, taskId: null });
  });
  it('inspects a generic intermediate folder before resolving presence and absence', async () => {
    const discovered = vi.fn(async (input: DiscoveryPage) =>
      input.links[0]?.title === 'Unterlagen'
        ? plan({}, ['link-0'], true)
        : input.links[0]?.title === 'Begleitmaterial'
          ? plan({ tutorialSheets: ['link-0'] })
          : verifiedPlan(input),
    );
    const result = await scan(
      new Map([
        [course.url, page(`<a href="${url('fold', 110)}">Unterlagen</a>`)],
        [
          url('fold', 110),
          page(
            `<a href="${url('fold', 111)}">Begleitmaterial</a>`,
            url('fold', 110),
          ),
        ],
        [
          url('fold', 111),
          page(
            `<a href="${url('file', 11)}">Woche 1.pdf</a>`,
            url('fold', 111),
          ),
        ],
      ]),
      discovered,
    );
    expect(discovered).toHaveBeenCalledTimes(3);
    expect(
      result.batch.courses[0]!.sourceDiscovery!.sources.lectures.status,
    ).toBe('not_present');
    expect(
      materialSummary(
        result.merged.workspace.courses[0]!,
        result.merged.documents,
      ).counts.tutorialSheets,
    ).toBe(1);
  });
  it('never reports absence after model or page failure and does not count unrelated root attachments', async () => {
    const failed = await scan(
      new Map([
        [course.url, page(`<a href="${url('file', 1)}">Organisation.pdf</a>`)],
      ]),
      async () => {
        throw new Error('Model unavailable');
      },
    );
    expect(failed.batch.courses[0]!.complete).toBe(false);
    expect(failed.batch.courses[0]!.documents).toHaveLength(0);
    expect(
      DISCOVERY_KINDS.every(
        (kind) =>
          failed.batch.courses[0]!.sourceDiscovery!.sources[kind].status ===
          'unknown',
      ),
    ).toBe(true);
    const unreadable = await scan(
      new Map([[course.url, page(`<a href="${url('fold', 111)}">A</a>`)]]),
      async () => plan({ lectures: ['link-0'] }),
    );
    expect(
      unreadable.batch.courses[0]!.sourceDiscovery!.sources.tutorials.status,
    ).toBe('unknown');
    expect(unreadable.batch.courses[0]!.complete).toBe(false);
  });
  it('keeps progress and weights when source routing replaces old broad classification', async () => {
    const scanned = await scan(
      new Map([
        [course.url, page(`<a href="${url('fold', 101)}">A</a>`)],
        [
          url('fold', 101),
          page(`<a href="${url('file', 1)}">Woche 1.pdf</a>`, url('fold', 101)),
        ],
      ]),
      async (input) =>
        input.stage === 'course'
          ? plan({ tutorials: ['link-0'] })
          : verifiedPlan(input),
    );
    const workspace = scanned.merged.workspace;
    workspace.courses[0]!.items[0]!.completion = 0.65;
    workspace.courses[0]!.items[0]!.weightOverride = 3;
    const again = synchronizeDocuments({
      workspace,
      batch: scanned.batch,
      existing: scanned.merged.documents,
      states: [
        {
          sourceId: course.id,
          courseId: workspace.courses[0]!.id,
          selected: true,
          baseline: true,
          materialSources: {
            ...emptyMaterialSources(),
            discovery: scanned.batch.courses[0]!.sourceDiscovery,
          },
        },
      ],
      rules: DEFAULT_SYNC_RULES,
    });
    expect(again.workspace.courses[0]!.items).toHaveLength(1);
    expect(again.workspace.courses[0]!.items[0]).toMatchObject({
      completion: 0.65,
      weightOverride: 3,
    });
    expect(
      materialSummary(again.workspace.courses[0]!, again.documents).counts
        .tutorials,
    ).toBe(1);
  });
  it('counts each exercise session once and counts its worksheet separately from attachments and answers', async () => {
    const result = await scan(
      new Map([
        [course.url, page(`<a href="${url('fold', 101)}">Praxis</a>`)],
        [
          url('fold', 101),
          page(`<a href="${url('sess', 201)}">Übung 1</a>`, url('fold', 101)),
        ],
        [
          url('sess', 201),
          page(
            `<a href="${url('file', 1)}">Notebook.ipynb</a><a href="${url('file', 2)}">Übungsblatt 1.pdf</a><a href="${url('file', 3)}">Musterlösung 1.pdf</a>`,
            url('sess', 201),
          ),
        ],
      ]),
      async (input) =>
        input.stage === 'course'
          ? plan({ exercises: ['link-0'] })
          : verifiedPlan(input),
    );
    const summary = materialSummary(
      result.merged.workspace.courses[0]!,
      result.merged.documents,
    );
    expect(summary.counts.exercises).toBe(1);
    expect(summary.counts.worksheets).toBe(1);
    expect(summary.total).toBe(2);
    expect(
      result.batch.courses[0]!.sourceDiscovery!.sources.worksheets.status,
    ).toBe('found');
  });
  it('refines a saved broad exercise folder into worksheets while respecting an explicit worksheet exclusion', async () => {
    const result = await scan(
      new Map([
        [course.url, page(`<a href="${url('fold', 101)}">A</a>`)],
        [
          url('fold', 101),
          page(`<a href="${url('file', 1)}">Serie 1.pdf</a>`, url('fold', 101)),
        ],
      ]),
      async (input) =>
        input.stage === 'course'
          ? plan({ worksheets: ['link-0'] })
          : verifiedPlan(input),
    );
    const sources = {
      ...emptyMaterialSources(),
      exercises: { status: 'confirmed' as const, url: url('fold', 101) },
      discovery: result.batch.courses[0]!.sourceDiscovery,
    };
    expect(
      classifyDocument(
        result.batch.courses[0]!.documents[0]!,
        DEFAULT_SYNC_RULES,
        sources,
      ),
    ).toMatchObject({
      category: 'Übungsblätter',
      materialKind: 'worksheets',
      relevant: true,
    });
    expect(
      classifyDocument(
        result.batch.courses[0]!.documents[0]!,
        DEFAULT_SYNC_RULES,
        { ...sources, worksheets: { status: 'none', url: null } },
      ).relevant,
    ).toBe(false);
  });
});
