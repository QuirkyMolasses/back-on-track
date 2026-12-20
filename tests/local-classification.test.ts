import { describe, expect, it } from 'vitest';
import {
  localClassificationKey,
  validLocalClassification,
  localModelPrompt,
  parseLocalModelOutput,
  localClassificationRequestSchema,
  emptyWorkspace,
  synchronizeDocuments,
  DEFAULT_SYNC_RULES,
  materialSummary,
  suggestedMaterialFolder,
  type DocumentInput,
  type LocalClassification,
  type SyncBatch,
} from '../packages/domain/src/index';

const document = (id = 1, title = 'Serie A.pdf'): DocumentInput => ({
  id: 'kit:file:' + id,
  title,
  url: 'https://ilias.studium.kit.edu/goto.php/file/' + id,
  objectType: 'file',
  objectId: null,
  documentId: null,
  folderPath: ['Unterlagen'],
  folderIds: ['kit:crs:100', 'kit:fold:101'],
  format: 'pdf',
  description: '',
  uploadedOn: '2026-10-20',
  modifiedOn: null,
  detectedAt: '2026-10-30T10:00:00Z',
});
const hint = (
  item: { title: string; folderPath?: string[] },
  kind: LocalClassification['kind'],
): LocalClassification => ({
  version: 1,
  modelId: 'model-a',
  inputKey: localClassificationKey(item),
  kind,
});
function initial() {
  const batch: SyncBatch = {
    version: 2,
    sourceKey: 'browser',
    checkedAt: '2026-10-30T10:00:00Z',
    courses: [
      {
        id: 'kit:crs:100',
        title: 'Testkurs',
        url: 'https://ilias.studium.kit.edu/goto.php/crs/100',
        complete: true,
        inventoryComplete: true,
        warnings: [],
        documents: [document()],
      },
    ],
  };
  const states = [
    {
      sourceId: 'kit:crs:100',
      selected: true,
      courseId: null,
      baseline: false,
    },
  ];
  const first = synchronizeDocuments({
    workspace: emptyWorkspace(),
    batch,
    existing: [],
    states,
    rules: DEFAULT_SYNC_RULES,
  });
  return {
    first,
    batch,
    states: [{ ...states[0]!, courseId: first.workspace.courses[0]!.id }],
  };
}
describe('bounded local model classification', () => {
  it('accepts only a complete one-to-one mapping of supplied keys and taxonomy labels', () => {
    expect(
      parseLocalModelOutput(
        '{"items":[{"key":"item-1","kind":"lectures"},{"key":"item-0","kind":"worksheets"}]}',
        ['item-0', 'item-1'],
      ),
    ).toHaveLength(2);
    for (const items of [
      [{ key: 'item-9', kind: 'lectures' }],
      [{ key: 'item-0', kind: 'new-kind' }],
      [{ key: 'item-0', kind: 'lectures', url: 'https://example.com' }],
      [
        { key: 'item-0', kind: 'lectures' },
        { key: 'item-0', kind: 'lectures' },
      ],
      [],
    ])
      expect(() =>
        parseLocalModelOutput(JSON.stringify({ items }), ['item-0']),
      ).toThrow();
    expect(() =>
      parseLocalModelOutput('```json\n{"items":[]}\n```', ['item-0']),
    ).toThrow();
  });
  it('redacts emails, links, tokens and oversized context before inference', () => {
    const value = localModelPrompt([
      {
        title:
          'Notes person@example.edu https://example.com/?rtoken=' +
          'a'.repeat(64),
        folderPath: ['ancestor', 'one', 'two', 'x'.repeat(500)],
      },
    ]);
    expect(value).not.toContain('person@example.edu');
    expect(value).not.toContain('https://');
    expect(value).not.toContain('a'.repeat(64));
    expect(value).not.toContain('ancestor');
    expect(JSON.parse(value).items[0].folders.at(-1)).toHaveLength(100);
  });
  it('invalidates hints when the title, ancestry or protocol changes', () => {
    const item = document();
    const localClassification = hint(item, 'worksheets');
    expect(validLocalClassification({ ...item, localClassification })).toEqual(
      localClassification,
    );
    expect(
      validLocalClassification({
        ...item,
        title: 'Changed.pdf',
        localClassification,
      }),
    ).toBeNull();
    expect(
      validLocalClassification({
        ...item,
        folderPath: ['Another folder'],
        localClassification,
      }),
    ).toBeNull();
    expect(
      localClassificationRequestSchema.safeParse({
        accountId: crypto.randomUUID(),
        requestId: crypto.randomUUID(),
        items: [
          {
            courseSourceId: 'kit:crs:100',
            target: 'document',
            sourceId: item.id,
            classification: { ...localClassification, version: 2 },
          },
        ],
      }).success,
    ).toBe(false);
  });
  it('refines an ambiguous item into a counted type without changing progress, weights or observed dates', () => {
    const { first, batch, states } = initial();
    const task = first.workspace.courses[0]!.items[0]!;
    task.completion = 0.7;
    task.weightOverride = 3;
    const observed = document();
    observed.localClassification = hint(observed, 'worksheets');
    const result = synchronizeDocuments({
      workspace: first.workspace,
      existing: first.documents,
      batch: {
        ...batch,
        sourceKey: 'local-ai',
        checkedAt: '2026-10-31T10:00:00Z',
        courses: [
          { ...batch.courses[0]!, complete: false, documents: [observed] },
        ],
      },
      states,
      rules: DEFAULT_SYNC_RULES,
    });
    expect(result.workspace.courses[0]!.items[0]).toMatchObject({
      id: task.id,
      completion: 0.7,
      weightOverride: 3,
    });
    expect(
      materialSummary(result.workspace.courses[0]!, result.documents).counts
        .worksheets,
    ).toBe(1);
    expect(result.documents[0]!.lastSeenAt).toBe(
      first.documents[0]!.lastSeenAt,
    );
    expect(result.workspace.courses[0]!.lastSyncAt).toBe(
      first.workspace.courses[0]!.lastSyncAt,
    );
    expect(result.events).toEqual([]);
    const next = synchronizeDocuments({
      workspace: result.workspace,
      existing: result.documents,
      batch,
      states,
      rules: DEFAULT_SYNC_RULES,
    });
    expect(next.documents[0]!.localClassification?.kind).toBe('worksheets');
    batch.courses[0]!.documents[0]!.title = 'Renamed.pdf';
    expect(
      synchronizeDocuments({
        workspace: next.workspace,
        existing: next.documents,
        batch,
        states,
        rules: DEFAULT_SYNC_RULES,
      }).documents[0]!.localClassification,
    ).toBeUndefined();
  });
  it('keeps manual categories, manual exclusions and confirmed source folders authoritative', () => {
    const { first, batch, states } = initial();
    first.documents[0]!.overrides = {
      category: 'Tutoriumsblätter',
      relevant: false,
    };
    const observed = document();
    observed.localClassification = hint(observed, 'lectures');
    const result = synchronizeDocuments({
      workspace: first.workspace,
      existing: first.documents,
      batch: {
        ...batch,
        courses: [{ ...batch.courses[0]!, documents: [observed] }],
      },
      states,
      rules: DEFAULT_SYNC_RULES,
    });
    expect(result.documents[0]).toMatchObject({
      category: 'Tutoriumsblätter',
      relevant: false,
    });
    first.documents[0]!.overrides = {};
    const confirmed = synchronizeDocuments({
      workspace: first.workspace,
      existing: first.documents,
      batch: {
        ...batch,
        courses: [{ ...batch.courses[0]!, documents: [observed] }],
      },
      states: [
        {
          ...states[0]!,
          materialSources: {
            lectures: { status: 'none', url: null },
            exercises: {
              status: 'confirmed',
              url: 'https://ilias.studium.kit.edu/goto.php/fold/101',
            },
          },
        },
      ],
      rules: DEFAULT_SYNC_RULES,
    });
    expect(confirmed.documents[0]!.category).toBe('Übungen');
  });
  it('excludes model-identified solutions and retains the old task progress safely', () => {
    const { first, batch, states } = initial();
    const task = first.workspace.courses[0]!.items[0]!;
    task.completion = 0.8;
    const observed = document();
    observed.localClassification = hint(observed, 'solutions');
    const result = synchronizeDocuments({
      workspace: first.workspace,
      existing: first.documents,
      batch: {
        ...batch,
        courses: [{ ...batch.courses[0]!, documents: [observed] }],
      },
      states,
      rules: DEFAULT_SYNC_RULES,
    });
    expect(result.documents[0]).toMatchObject({
      taskId: null,
      relevant: false,
    });
    expect(result.workspace.courses[0]!.items[0]).toMatchObject({
      id: task.id,
      completion: 0.8,
      relevant: false,
    });
    expect(
      materialSummary(result.workspace.courses[0]!, result.documents).total,
    ).toBe(0);
  });
  it('uses a validated folder hint only when no named folder exists and never suggests solutions', () => {
    const folder = {
      id: 'kit:fold:101',
      title: 'Lesestoff',
      url: 'https://ilias.studium.kit.edu/goto.php/fold/101',
    };
    const ai = { ...folder, localClassification: hint(folder, 'lectures') };
    expect(suggestedMaterialFolder([ai], 'lectures')).toBe(ai);
    const named = {
      id: 'kit:fold:102',
      title: 'Vorlesungsfolien',
      url: 'https://ilias.studium.kit.edu/goto.php/fold/102',
    };
    expect(suggestedMaterialFolder([ai, named], 'lectures')).toBe(named);
    expect(
      suggestedMaterialFolder(
        [{ ...folder, localClassification: hint(folder, 'solutions') }],
        'lectures',
      ),
    ).toBeUndefined();
  });
});
