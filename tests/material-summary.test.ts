import { describe, expect, it } from 'vitest';
import {
  materialKind,
  materialSummary,
  materialCompletion,
  setMaterialCompleted,
  calculateProgress,
  reconcileMaterialEditorChange,
  setMaterialWeight,
  type StoredDocument,
} from '../packages/domain/src/index';
import { fixtureCourse, fixtureItem } from './helpers';

function document(
  courseId: string,
  id: number,
  title: string,
  extra: Partial<StoredDocument> = {},
): StoredDocument {
  return {
    id: `kit:file:${id}`,
    courseId,
    courseSourceId: 'kit:crs:100',
    taskId: null,
    title,
    url: `https://ilias.studium.kit.edu/goto.php/file/${id}`,
    objectType: 'file',
    objectId: null,
    documentId: null,
    folderPath: [],
    folderIds: [],
    format: 'pdf',
    description: '',
    uploadedOn: null,
    modifiedOn: null,
    detectedAt: '2026-10-29T12:00:00Z',
    firstSeenAt: '2026-10-29T12:00:00Z',
    lastSeenAt: '2026-10-29T12:00:00Z',
    category: 'Übungen',
    relevant: true,
    confidence: 1,
    needsReview: false,
    missing: false,
    overrides: {},
    ...extra,
  };
}

describe('learning material counts', () => {
  it('weights observed documents without learning items and excludes solutions and missing files', () => {
    const course = fixtureCourse({ items: [], categories: [] });
    const docs = [
      document(course.id, 1, 'Vorlesung 1.pdf'),
      document(course.id, 2, 'Vorlesung 2.pdf'),
      document(course.id, 3, 'Übungsblatt 1.pdf'),
      document(course.id, 4, 'Übungsblatt 1 Musterlösung.pdf'),
      document(course.id, 5, 'Vorlesung 3.pdf', { missing: true }),
      document(course.id, 6, 'Vorlesung 4.pdf', { relevant: false }),
    ];
    const next = setMaterialWeight(course, 'lectures', 3);
    expect(calculateProgress(next, '2026-01-16', docs)).toMatchObject({
      totalWeight: 7,
      completedWeight: 0,
      actual: 0,
    });
    expect(materialSummary(next, docs).counts.lectures).toBe(2);
    expect(materialSummary(next, docs).counts.worksheets).toBe(1);
  });
  it('counts partial grouped units once and sets exact completion without changing weights or other types', () => {
    const course = fixtureCourse();
    course.categories[0]!.name = 'Vorlesungen';
    const category = course.categories[0]!;
    const first = fixtureItem(category.id, {
      title: 'Vorlesung 1',
      completion: 1,
      weightOverride: 3,
    });
    const partial = fixtureItem(category.id, {
      title: 'Vorlesung 2',
      completion: 0.4,
    });
    const untouched = fixtureItem(category.id, {
      title: 'Vorlesung 3',
      completion: 0.2,
    });
    const exercise = fixtureItem(category.id, {
      title: 'Übung 1',
      completion: 0.7,
    });
    const solution = fixtureItem(category.id, {
      title: 'Musterlösung',
      completion: 1,
    });
    course.items = [first, partial, untouched, exercise, solution];
    const docs = [
      document(course.id, 1, 'Vorlesung 1.pdf', { taskId: first.id }),
      document(course.id, 2, 'Vorlesung 1.pptx', { taskId: first.id }),
    ];
    const before = structuredClone(course);
    expect(materialCompletion(course, docs).completed.lectures).toBeCloseTo(
      1.6,
    );
    expect(materialCompletion(course, docs).partial.lectures).toBe(2);
    const next = setMaterialCompleted(course, 'lectures', 2, docs);
    expect(next.items.map((item) => item.completion)).toEqual([
      1, 1, 0, 0.7, 1,
    ]);
    expect(materialSummary(next, docs).counts.lectures).toBe(3);
    expect(materialCompletion(next, docs).completed.lectures).toBe(2);
    expect(next.items.map((item) => ({ ...item, completion: 0 }))).toEqual(
      before.items.map((item) => ({ ...item, completion: 0 })),
    );
    expect(course).toEqual(before);
    const reduced = setMaterialCompleted(next, 'lectures', 1, docs);
    expect(reduced.items.map((item) => item.completion)).toEqual([
      1, 0, 0, 0.7, 1,
    ]);
    expect(calculateProgress(next, '2026-01-25').completedWeight).toBeCloseTo(
      4.7,
    );
    expect(calculateProgress(next, '2026-01-25').totalWeight).toBe(6);
  });
  it('keeps shared exercise/worksheet units consistent and reports shared progress', () => {
    const course = fixtureCourse();
    const item = course.items[0]!;
    item.completion = 0;
    const docs = [
      document(course.id, 1, 'Übung 1.ipynb', { taskId: item.id }),
      document(course.id, 2, 'Übungsblatt 1.pdf', { taskId: item.id }),
    ];
    const next = setMaterialCompleted(course, 'worksheets', 1, docs);
    expect(materialCompletion(next, docs)).toMatchObject({
      shared: true,
      completed: { exercises: 1, worksheets: 1 },
    });
  });
  it('reflects removing an imported item without counting its orphaned document again', () => {
    const before = fixtureCourse();
    before.categories[0]!.name = 'Vorlesungen';
    const item = before.items[0]!;
    item.title = 'Vorlesung 1';
    item.completion = 1;
    const docs = [
      document(before.id, 1, 'Vorlesung 1.pdf', { taskId: item.id }),
      document(before.id, 2, 'Vorlesung 1.pptx', { taskId: item.id }),
    ];
    const original = structuredClone(docs);
    const after = reconcileMaterialEditorChange(
      before,
      { ...before, items: [] },
      docs,
    );
    expect(materialSummary(after, docs).counts.lectures).toBe(0);
    expect(materialCompletion(after, docs).completed.lectures).toBe(0);
    expect(docs).toEqual(original);
    expect(after.materialPlan!.lectures).toEqual({ total: 0 });
  });
  it('updates both shared type counters once and excludes answers during detailed edits', () => {
    const before = fixtureCourse({
      materialPlan: {
        exercises: { total: 10, completed: 7 },
        worksheets: { total: 10, completed: 7 },
      },
    });
    before.items[0]!.completion = 0;
    const item = before.items[0]!;
    const docs = [
      document(before.id, 1, 'Übung 1.ipynb', { taskId: item.id }),
      document(before.id, 2, 'Übungsblatt 1.pdf', { taskId: item.id }),
      document(before.id, 3, 'Musterlösung.pdf', { taskId: item.id }),
    ];
    const after = reconcileMaterialEditorChange(
      before,
      {
        ...before,
        items: [{ ...item, completion: 1 }],
      },
      docs,
    );
    expect(after.materialPlan).toEqual({
      exercises: { total: 10, completed: 8 },
      worksheets: { total: 10, completed: 8 },
    });
    expect(materialSummary(after, docs).total).toBe(20);
  });
  it('creates a linked learning item for an observed unit without a task, so its completion persists', () => {
    const course = fixtureCourse({ items: [], categories: [] });
    const docs = [document(course.id, 1, 'Vorlesung 1.pdf')];
    const next = setMaterialCompleted(course, 'lectures', 1, docs);
    expect(next.items).toHaveLength(1);
    expect(next.items[0]).toMatchObject({
      completion: 1,
      source: { id: docs[0]!.id, documentIds: [docs[0]!.id] },
    });
    expect(materialSummary(next, docs).counts.lectures).toBe(1);
    expect(materialCompletion(next, docs).completed.lectures).toBe(1);
    expect(calculateProgress(next, '2026-01-25').actual).toBe(1);
    expect(
      materialCompletion(setMaterialCompleted(next, 'lectures', 0, docs), docs)
        .completed.lectures,
    ).toBe(0);
    const otherDocs = [1, 2].map((id) =>
      document(course.id, id, `Notizen ${id}.txt`, { category: 'Sonstiges' }),
    );
    const other = setMaterialCompleted(course, 'other', 2, otherDocs);
    expect(other.categories).toHaveLength(1);
    expect(materialCompletion(other, otherDocs).completed.other).toBe(2);
  });
  it('rejects invalid counts, preserves an unchanged fractional count and supports uncategorized materials', () => {
    const course = fixtureCourse();
    const before = structuredClone(course);
    expect(setMaterialCompleted(course, 'other', 0.6)).toBe(course);
    expect(setMaterialCompleted(course, 'other', 0).items[0]!.completion).toBe(
      0,
    );
    expect(setMaterialCompleted(course, 'other', 1).items[0]!.completion).toBe(
      1,
    );
    for (const value of [-1, 1.5, 2, NaN, Infinity])
      expect(() => setMaterialCompleted(course, 'other', value)).toThrow();
    expect(course).toEqual(before);
    course.items[0]!.relevant = false;
    expect(() => setMaterialCompleted(course, 'other', 1)).toThrow();
  });
  it('creates fractional progress for a document-backed unit without counting its alternate formats twice', () => {
    const course = fixtureCourse({ items: [], categories: [] });
    const taskId = crypto.randomUUID();
    const docs = [
      document(course.id, 1, 'Vorlesung 1.pdf', { taskId }),
      document(course.id, 2, 'Vorlesung 1.pptx', { taskId }),
    ];
    const next = setMaterialCompleted(course, 'lectures', 0.25, docs);
    expect(next.items).toHaveLength(1);
    expect(next.items[0]).toMatchObject({
      completion: 0.25,
      source: { documentIds: docs.map((doc) => doc.id) },
    });
    expect(materialSummary(next, docs).counts.lectures).toBe(1);
    expect(materialCompletion(next, docs).completed.lectures).toBe(0.25);
    expect(calculateProgress(next, '2026-01-25', docs).actual).toBe(0.25);
  });
  it.each([
    ['Vorlesungsfolien', 'lectures'],
    ['Lecture 02', 'lectures'],
    ['VL_03.pdf', 'lectures'],
    ['Übung 1.ipynb', 'exercises'],
    ['Uebungen', 'exercises'],
    ['Exercises', 'exercises'],
    ['Übungsblatt 1', 'worksheets'],
    ['Uebungsblaetter', 'worksheets'],
    ['Exercise sheet 1', 'worksheets'],
    ['Problem set 1', 'worksheets'],
    ['Tutoriumsblätter', 'tutorialSheets'],
    ['Tutorium 1', 'tutorials'],
    ['Tutorial session 1', 'tutorials'],
    ['Tutorial sheet 1', 'tutorialSheets'],
    ['tut_01.pdf', 'tutorialSheets'],
  ])('recognizes %s as %s', (label, expected) =>
    expect(materialKind(label)).toBe(expected),
  );

  it('counts the four kinds separately, deduplicates alternate formats, and never adds solutions', () => {
    const course = fixtureCourse({ items: [] });
    const exercise = crypto.randomUUID();
    const lecture = crypto.randomUUID();
    const docs = [
      document(course.id, 1, 'Vorlesung 1.pdf', { taskId: lecture }),
      document(course.id, 2, 'Vorlesung 1.pptx', { taskId: lecture }),
      document(course.id, 3, 'Übung 1.ipynb', { taskId: exercise }),
      document(course.id, 4, 'Übung 1.pdf', { taskId: exercise }),
      // Older grouping may share a task across an exercise and its worksheet.
      document(course.id, 5, 'Übungsblatt 1.pdf', { taskId: exercise }),
      document(course.id, 6, 'Tutoriumsblatt 1.pdf'),
      document(course.id, 7, 'Musterlösung 1.pdf'),
      document(course.id, 8, 'Übung 2 Loesung.pdf'),
      document(course.id, 9, 'blatt_02.pdf', {
        folderPath: ['Übungen', 'Lösungen'],
      }),
      document(course.id, 10, 'Notizen.txt', {
        taskId: lecture,
        category: 'Sonstiges',
      }),
    ];
    expect(materialSummary(course, docs)).toEqual({
      counts: {
        lectures: 1,
        exercises: 1,
        worksheets: 1,
        tutorials: 0,
        tutorialSheets: 1,
      },
      other: 0,
      total: 4,
    });
  });

  it('uses a saved user classification before titles, and the nearest folder before broad categories', () => {
    const course = fixtureCourse({ items: [] });
    const docs = [
      document(course.id, 1, 'Kapitel 1.pdf', {
        folderPath: ['Vorlesungsfolien'],
      }),
      document(course.id, 2, '01.pdf', {
        folderPath: ['Übungen', 'Tutoriumsblätter'],
      }),
      document(course.id, 3, 'Vorlesung 2.pdf', {
        overrides: { category: 'Übungsblätter' },
      }),
    ];
    expect(materialSummary(course, docs).counts).toEqual({
      lectures: 1,
      exercises: 0,
      tutorials: 0,
      worksheets: 1,
      tutorialSheets: 1,
    });
    const category = {
      id: crypto.randomUUID(),
      name: 'Tutoriumsblätter',
      weight: 1,
      order: 0,
    };
    const item = fixtureItem(category.id, { overrides: ['categoryId'] });
    course.categories = [category];
    course.items = [item];
    expect(
      materialSummary(course, [
        document(course.id, 4, 'Vorlesung 2.pdf', { taskId: item.id }),
      ]).counts.tutorialSheets,
    ).toBe(1);
  });

  it('does not count missing or excluded files through their stale tasks, or count another course', () => {
    const course = fixtureCourse();
    const item = course.items[0]!;
    const cases: Partial<StoredDocument>[] = [
      { missing: true },
      { relevant: false },
      { title: 'Musterlösung.pdf' },
    ];
    for (const extra of cases) {
      expect(
        materialSummary(course, [
          document(course.id, 1, 'Vorlesung 1.pdf', {
            taskId: item.id,
            ...extra,
          }),
        ]).total,
      ).toBe(0);
    }
    expect(
      materialSummary({ ...course, items: [] }, [
        document(crypto.randomUUID(), 1, 'Vorlesung 1.pdf'),
      ]).total,
    ).toBe(0);
  });

  it('counts manual and legacy materials alongside document-backed units, without changing progress', () => {
    const course = fixtureCourse();
    const category = course.categories[0]!;
    category.name = 'Vorlesungen';
    const imported = course.items[0]!;
    imported.title = 'Vorlesung 1.pdf';
    imported.source = {
      id: 'kit:task:100:1',
      title: imported.title,
      category: 'Vorlesungen',
      url: 'https://ilias.studium.kit.edu/goto.php/file/1',
      uploadedOn: null,
      documentIds: ['kit:file:1', 'kit:file:2'],
    };
    course.items.push(
      fixtureItem(category.id, { title: 'Vorlesung 2' }),
      fixtureItem(category.id, { title: 'Musterlösung.pdf' }),
    );
    const before = structuredClone(course);
    expect(
      materialSummary(course, [
        document(course.id, 1, imported.title, { taskId: imported.id }),
      ]).counts.lectures,
    ).toBe(2);
    expect(materialSummary(course).counts.lectures).toBe(2);
    expect(materialSummary(course, []).counts.lectures).toBe(1);
    expect(course).toEqual(before);
  });

  it('does not guess a category for an unrecognized manual learning activity', () => {
    const course = fixtureCourse();
    expect(materialSummary(course)).toEqual({
      counts: {
        lectures: 0,
        exercises: 0,
        worksheets: 0,
        tutorials: 0,
        tutorialSheets: 0,
      },
      other: 1,
      total: 1,
    });
    course.items[0]!.relevant = false;
    expect(materialSummary(course).total).toBe(0);
  });
});
