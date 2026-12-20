import { describe, expect, it } from 'vitest';
import {
  calculateProgress,
  coursePace,
  materialPaces,
  materialSummary,
  materialCompletion,
  observedMaterialSummary,
  setMaterialTotal,
  setMaterialCompleted,
  resetMaterialPlan,
  setMaterialWeight,
  resetMaterialWeight,
  materialPlanningStats,
  reconcileMaterialEditorChange,
  overallPace,
  courseSchema,
  workspaceChanges,
  applyWorkspaceChanges,
  emptyWorkspace,
  examProgram,
} from '../packages/domain/src/index';
import { fixtureCourse, fixtureItem } from './helpers';

const today = '2026-01-16';
const manual = (ects: number | null = 6, done = 7) =>
  fixtureCourse({
    items: [],
    categories: [],
    ects,
    materialPlan: { lectures: { total: 10, completed: done } },
  });

describe('manual material totals and per-type pace', () => {
  it.each([
    'lectures',
    'exercises',
    'worksheets',
    'tutorials',
    'tutorialSheets',
    'other',
  ] as const)(
    'accepts fractional completed counts for %s and calculates weighted pace',
    (kind) => {
      const c = fixtureCourse({ items: [], categories: [], ects: 6 });
      const next = setMaterialCompleted(
        setMaterialWeight(setMaterialTotal(c, kind, 10), kind, 2),
        kind,
        2.75,
      );
      expect(courseSchema.parse(next).materialPlan![kind]!.completed).toBe(
        2.75,
      );
      expect(materialCompletion(next).completed[kind]).toBe(2.75);
      expect(materialPlanningStats(next)[kind]).toMatchObject({
        equivalent: 2.75,
        completedWeight: 5.5,
        totalWeight: 20,
      });
      expect(calculateProgress(next, today).actual).toBe(0.275);
      expect(materialPaces(next, today)[kind].days).toBeCloseTo(-6.75);
      expect(coursePace(next, today).days).toBeCloseTo(-6.75);
      expect(overallPace([next], today).days).toBeCloseTo(-6.75);
      expect(() => setMaterialTotal(next, kind, 2)).toThrow();
      expect(next.items).toEqual([]);
      expect(c.materialPlan).toBeUndefined();
    },
  );
  it.each([-1, 10.01, NaN, Infinity])(
    'rejects invalid completed counts %s',
    (count) => {
      const c = manual();
      const before = structuredClone(c);
      expect(() => setMaterialCompleted(c, 'lectures', count)).toThrow();
      expect(
        courseSchema.safeParse({
          ...c,
          materialPlan: { lectures: { total: 10, completed: count } },
        }).success,
      ).toBe(false);
      expect(c).toEqual(before);
    },
  );
  it('plans a course entirely from entered totals, without files or fabricated learning items', () => {
    const c = manual();
    expect(calculateProgress(c, today).actual).toBe(0.7);
    expect(materialPaces(c, today).lectures.days).toBeCloseTo(6);
    expect(coursePace(c, today).days).toBeCloseTo(6);
    expect(c.items).toEqual([]);
  });
  it('calculates each type separately, then preserves the existing unit weights for course pace', () => {
    const c = manual();
    c.categories = [
      { id: crypto.randomUUID(), name: 'Vorlesungen', weight: 2, order: 0 },
      { id: crypto.randomUUID(), name: 'Übungsblätter', weight: 1, order: 1 },
    ];
    c.materialPlan!.worksheets = { total: 10, completed: 2 };
    expect(materialPaces(c, today).worksheets.days).toBeCloseTo(-9);
    expect(materialPaces(c, today).lectures.days).toBeCloseTo(6);
    expect(coursePace(c, today).days).toBeCloseTo(1);
  });
  it('retains manual totals when sync finds more files and offers an explicit return to observed counts', () => {
    const c = fixtureCourse();
    c.categories[0]!.name = 'Vorlesungen';
    c.items[0]!.title = 'Vorlesung 1';
    const planned = setMaterialCompleted(
      setMaterialTotal(c, 'lectures', 12),
      'lectures',
      8,
    );
    const synced = {
      ...planned,
      items: [
        ...planned.items,
        fixtureItem(c.categories[0]!.id, {
          title: 'Vorlesung 2',
          completion: 0,
        }),
      ],
    };
    expect(observedMaterialSummary(synced).counts.lectures).toBe(2);
    expect(materialSummary(synced).counts.lectures).toBe(12);
    expect(materialCompletion(synced).completed.lectures).toBe(8);
    expect(calculateProgress(synced, today).actual).toBeCloseTo(8 / 12);
    const auto = resetMaterialPlan(synced, 'lectures');
    expect(materialSummary(auto).counts.lectures).toBe(2);
    expect(materialCompletion(auto).completed.lectures).toBe(1);
    expect(auto.items).toEqual(synced.items);
  });
  it('retains partial work and item weight overrides with a larger manual denominator', () => {
    const c = fixtureCourse();
    c.categories[0]!.name = 'Vorlesungen';
    c.items[0]!.title = 'Vorlesung 1';
    c.items[0]!.weightOverride = 3;
    const next = setMaterialTotal(c, 'lectures', 10);
    expect(calculateProgress(next, today).actual).toBeCloseTo(0.06);
    expect(materialPaces(next, today).lectures.equivalent).toBeCloseTo(0.6);
    expect(next.items).toEqual(c.items);
    expect(() =>
      setMaterialTotal(
        setMaterialCompleted(next, 'lectures', 5),
        'lectures',
        4,
      ),
    ).toThrow();
  });
  it.each([-1, 1.5, 10001, NaN, Infinity])(
    'rejects invalid totals %s without changing the course',
    (total) => {
      const c = manual();
      const before = structuredClone(c);
      expect(() => setMaterialTotal(c, 'lectures', total)).toThrow();
      expect(c).toEqual(before);
    },
  );
  it('does not invent pace for zero totals, missing dates, invalid intervals or zero-weight work', () => {
    expect(coursePace(manual(6, 0), today).days).not.toBeNull();
    expect(
      materialPaces(
        { ...manual(), materialPlan: { lectures: { total: 0, completed: 0 } } },
        today,
      ).lectures.days,
    ).toBeNull();
    expect(coursePace({ ...manual(), examDate: null }, today).days).toBeNull();
    expect(
      coursePace({ ...manual(), startDate: '2026-02-01' }, today).days,
    ).toBeNull();
    const c = manual();
    c.categories = [
      { id: crypto.randomUUID(), name: 'Vorlesungen', order: 0, weight: 0 },
    ];
    expect(coursePace(c, today).days).toBeNull();
  });
  it('uses calendar days before/at/after deadlines and keeps overdue age separate', () => {
    const c = manual(6, 5);
    expect(coursePace(c, '2025-12-31').days).toBe(15);
    expect(coursePace(c, '2026-01-31').days).toBe(-15);
    expect(coursePace(c, '2026-02-03')).toMatchObject({
      days: -18,
      progress: { overdueDays: 3 },
    });
    expect(coursePace(manual(6, 10), '2026-02-03').days).toBe(-3);
    const leap = {
      ...c,
      startDate: '2028-02-28',
      examDate: '2028-03-01',
      bufferDays: 0,
    };
    expect(coursePace(leap, '2028-02-29').days).toBe(0);
    const dst = {
      ...c,
      startDate: '2026-10-24',
      examDate: '2026-10-26',
      bufferDays: 0,
    };
    expect(coursePace(dst, '2026-10-25').days).toBe(0);
  });
  it('tracks upload-based deadlines and never treats undated manual work as an upload', () => {
    expect(coursePace({ ...manual(), mode: 'track' }, today).days).toBeNull();
    const c = fixtureCourse({ mode: 'track' });
    c.categories[0]!.name = 'Vorlesungen';
    const p = coursePace(setMaterialTotal(c, 'lectures', 2), today);
    expect(p.progress.deadline).toBe('2026-01-31');
    expect(p.days).toBeCloseTo(-6);
  });
});

describe('weights per material element', () => {
  it('weights manually counted types without categories and updates course and overall pace', () => {
    const c = manual(6, 8);
    c.materialPlan!.worksheets = { total: 10, completed: 2 };
    expect(coursePace(c, today).days).toBeCloseTo(0);
    const next = setMaterialWeight(c, 'lectures', 2);
    expect(next.items).toEqual([]);
    expect(next.categories).toEqual([]);
    expect(calculateProgress(next, today)).toMatchObject({
      totalWeight: 30,
      completedWeight: 18,
    });
    expect(coursePace(next, today).days).toBeCloseTo(3);
    expect(overallPace([next, manual(3, 4)], today).days).toBeCloseTo(1);
    expect(materialPaces(next, today).lectures.days).toBeCloseTo(9);
    expect(materialPaces(next, today).worksheets.days).toBeCloseTo(-9);
  });
  it('applies independent fractional weights for all five types', () => {
    const c = manual();
    c.materialPlan = {
      lectures: { total: 10, completed: 8, weight: 2 },
      exercises: { total: 4, completed: 1, weight: 1.5 },
      worksheets: { total: 6, completed: 2, weight: 3 },
      tutorials: { total: 3, completed: 3, weight: 0.5 },
      tutorialSheets: { total: 5, completed: 0, weight: 4 },
    };
    const progress = calculateProgress(c, today);
    expect(progress.totalWeight).toBe(65.5);
    expect(progress.completedWeight).toBe(25);
    expect(progress.actual).toBeCloseTo(25 / 65.5);
  });
  it('uses the selected type weight for imported units even when their category is generic', () => {
    const c = fixtureCourse();
    c.items[0]!.title = 'Vorlesung 1';
    c.items[0]!.completion = 1;
    c.items.push(
      fixtureItem(c.categories[0]!.id, {
        title: 'Übungsblatt 1',
        completion: 0,
      }),
    );
    const next = setMaterialWeight(c, 'lectures', 3);
    expect(next.materialPlan!.lectures).toEqual({ weight: 3 });
    expect(calculateProgress(next, today).actual).toBe(0.75);
    expect(coursePace(next, today).days).toBeCloseTo(7.5);
    expect(materialSummary(next)).toEqual(materialSummary(c));
  });
  it('keeps an individual override without spreading it to manually counted units', () => {
    const c = fixtureCourse();
    c.items[0]!.title = 'Vorlesung 1';
    c.items[0]!.weightOverride = 10;
    c.items[0]!.completion = 0.5;
    c.materialPlan = { lectures: { total: 10, completed: 4, weight: 2 } };
    expect(materialPlanningStats(c).lectures).toMatchObject({
      total: 10,
      unitWeight: 2,
      totalWeight: 28,
      completedWeight: 12,
      equivalent: 4,
    });
    expect(calculateProgress(c, today).actual).toBeCloseTo(12 / 28);
  });
  it('excludes a zero-weight type while retaining counts and explicit individual weights', () => {
    const c = manual(6, 8);
    c.materialPlan!.worksheets = { total: 10, completed: 2 };
    const next = setMaterialWeight(c, 'lectures', 0);
    expect(materialSummary(next).counts.lectures).toBe(10);
    expect(materialPaces(next, today).lectures.days).toBeNull();
    expect(calculateProgress(next, today).actual).toBeCloseTo(0.2);
    expect(coursePace(next, today).days).toBeCloseTo(-9);
    expect(
      coursePace(setMaterialWeight(manual(), 'lectures', 0), today).days,
    ).toBeNull();
    const item = fixtureCourse();
    item.items[0]!.title = 'Vorlesung 1';
    item.items[0]!.weightOverride = 3;
    expect(
      calculateProgress(setMaterialWeight(item, 'lectures', 0), today)
        .totalWeight,
    ).toBe(3);
  });
  it('restores sync counts independently of weights and resets weights independently of counts', () => {
    const c = setMaterialWeight(manual(), 'lectures', 2.5);
    const counted = resetMaterialPlan(c, 'lectures');
    expect(counted.materialPlan!.lectures).toEqual({ weight: 2.5 });
    const weighted = resetMaterialWeight(c, 'lectures');
    expect(weighted.materialPlan!.lectures).toEqual({
      total: 10,
      completed: 7,
    });
    expect(c.materialPlan!.lectures!.weight).toBe(2.5);
  });
  it('changing a uniform weight leaves a single-type course percentage unchanged', () => {
    expect(
      calculateProgress(setMaterialWeight(manual(), 'lectures', 5), today)
        .actual,
    ).toBe(0.7);
  });
  it.each([-1, 10001, NaN, Infinity])(
    'rejects invalid per-element weight %s',
    (weight) => {
      const c = manual();
      const before = structuredClone(c);
      expect(() => setMaterialWeight(c, 'lectures', weight)).toThrow();
      expect(c).toEqual(before);
    },
  );
  it('saves independent weight and count edits through the workspace field API', () => {
    const before = { ...emptyWorkspace(), courses: [manual()] };
    const weighted = {
      ...before,
      courses: [setMaterialWeight(before.courses[0]!, 'lectures', 2)],
    };
    const counted = {
      ...before,
      courses: [setMaterialTotal(before.courses[0]!, 'lectures', 12)],
    };
    const a = applyWorkspaceChanges(before, workspaceChanges(before, weighted));
    const b = applyWorkspaceChanges(
      a.workspace,
      workspaceChanges(before, counted),
    );
    expect(b.conflicts).toEqual([]);
    expect(b.workspace.courses[0]!.materialPlan!.lectures).toEqual({
      total: 12,
      completed: 7,
      weight: 2,
    });
  });
});

describe('detailed edits and overview counts', () => {
  function courseWithManualCounts() {
    const course = fixtureCourse({
      materialPlan: {
        lectures: { total: 10, completed: 7 },
        worksheets: { total: 4, completed: 2 },
      },
    });
    course.categories[0]!.name = 'Vorlesungen';
    course.items[0]!.title = 'Vorlesung 1';
    course.items[0]!.completion = 1;
    return course;
  }
  it('adjusts the completed override by the detailed edit instead of discarding unimported progress', () => {
    const before = courseWithManualCounts();
    const after = reconcileMaterialEditorChange(before, {
      ...before,
      items: before.items.map((item) => ({ ...item, completion: 0.5 })),
    });
    expect(after.materialPlan!.lectures).toEqual({ total: 10, completed: 6.5 });
    expect(materialCompletion(after)).toMatchObject({
      completed: { lectures: 6.5 },
      partial: { lectures: 1 },
    });
    expect(materialPaces(after, today).lectures.equivalent).toBe(6.5);
    expect(after.materialPlan!.worksheets).toEqual(
      before.materialPlan!.worksheets,
    );
    expect(before.items[0]!.completion).toBe(1);
  });
  it('adds and removes detailed units from manual totals and completed counts', () => {
    const before = courseWithManualCounts();
    const added = reconcileMaterialEditorChange(before, {
      ...before,
      items: [
        ...before.items,
        fixtureItem(before.categories[0]!.id, {
          title: 'Vorlesung 2',
          completion: 1,
        }),
      ],
    });
    expect(added.materialPlan!.lectures).toEqual({ total: 11, completed: 8 });
    const deleted = reconcileMaterialEditorChange(added, {
      ...added,
      items: added.items.slice(0, 1),
    });
    expect(deleted.materialPlan).toEqual(before.materialPlan);
  });
  it('moves counts between types after an explicit classification or relevance edit', () => {
    const before = courseWithManualCounts();
    const category = {
      id: crypto.randomUUID(),
      name: 'Übungsblätter',
      weight: 1,
      order: 1,
    };
    const moved = reconcileMaterialEditorChange(before, {
      ...before,
      categories: [...before.categories, category],
      items: before.items.map((item) => ({
        ...item,
        categoryId: category.id,
        overrides: ['categoryId'],
      })),
    });
    expect(moved.materialPlan).toEqual({
      lectures: { total: 9, completed: 6 },
      worksheets: { total: 5, completed: 3 },
    });
    const excluded = reconcileMaterialEditorChange(moved, {
      ...moved,
      items: moved.items.map((item) => ({ ...item, relevant: false })),
    });
    expect(excluded.materialPlan!.worksheets).toEqual({
      total: 4,
      completed: 2,
    });
  });
  it('leaves sync-derived counts automatic and never creates overrides for a weight-only edit', () => {
    const before = fixtureCourse();
    const changed = {
      ...before,
      items: before.items.map((item) => ({ ...item, completion: 1 })),
    };
    expect(reconcileMaterialEditorChange(before, changed)).toEqual(changed);
    expect(
      reconcileMaterialEditorChange(before, changed).materialPlan,
    ).toBeUndefined();
    const manual = courseWithManualCounts();
    const weighted = reconcileMaterialEditorChange(manual, {
      ...manual,
      categories: manual.categories.map((category) => ({
        ...category,
        weight: 3,
      })),
    });
    expect(weighted.materialPlan).toEqual(manual.materialPlan);
    expect(calculateProgress(weighted, today).totalWeight).toBe(34);
  });
});

describe('ECTS weighted overall pace', () => {
  it('uses the requested signed weighted average, allowing ahead and behind to offset', () => {
    const a = manual(6, 7),
      b = manual(3, 4);
    const p = overallPace([a, b], today);
    expect(p.ects).toBe(9);
    expect(p.days).toBeCloseTo(3);
    expect(p.incomplete).toBe(false);
    expect(overallPace([a, { ...b, ects: 12 }], today).days).toBeCloseTo(0);
  });
  it('does not silently include missing ECTS/dates in the denominator or report zero for empty input', () => {
    const a = manual(),
      missing = manual(null),
      invalid = { ...manual(12), examDate: null },
      zero = manual(0);
    const p = overallPace([a, missing, invalid, zero], today);
    expect(p.days).toBeCloseTo(6);
    expect(p.ects).toBe(6);
    expect(p.incomplete).toBe(true);
    expect(overallPace([], today).days).toBeNull();
    expect(overallPace([missing], today).days).toBeNull();
    expect(overallPace([a, zero], today).incomplete).toBe(false);
  });
  it('accepts fractional credits, validates bounds, and rounds only in presentation', () => {
    expect(courseSchema.parse(manual(7.5)).ects).toBe(7.5);
    for (const ects of [-1, 61, Infinity, NaN])
      expect(courseSchema.safeParse(manual(ects)).success).toBe(false);
    expect(
      overallPace([manual(1.25, 7), manual(2.5, 4)], today).days,
    ).toBeCloseTo(0, 12);
  });
  it('supports field-based automatic saves for independent ECTS and material edits', () => {
    const before = { ...emptyWorkspace(), courses: [fixtureCourse()] };
    const next = {
      ...before,
      courses: [
        {
          ...before.courses[0]!,
          ects: 6,
          materialPlan: { lectures: { total: 12, completed: 4 } },
        },
      ],
    };
    const edits = workspaceChanges(before, next);
    expect(applyWorkspaceChanges(before, edits).workspace).toEqual(next);
    const changed = {
      ...next,
      courses: [
        {
          ...next.courses[0]!,
          materialPlan: {
            lectures: { total: 14, completed: 4 },
            exercises: { total: 3 },
          },
        },
      ],
    };
    expect(
      applyWorkspaceChanges(next, workspaceChanges(next, changed)).workspace,
    ).toEqual(changed);
  });
});

describe('explicit stay-on-track learning deadlines', () => {
  it('plans manual counts without upload dates and updates every pace from the entered date', () => {
    const c = { ...manual(6, 7), mode: 'track' as const };
    expect(coursePace(c, today).days).toBeNull();
    c.materialPlan!.trackDeadline = '2026-01-31';
    expect(coursePace(c, today).days).toBeCloseTo(6);
    expect(materialPaces(c, today).lectures.days).toBeCloseTo(6);
    expect(overallPace([c], today).days).toBeCloseTo(6);
    c.materialPlan!.trackDeadline = '2026-01-21';
    expect(coursePace(c, today).days).toBeCloseTo(-1);
    expect(materialPaces(c, today).lectures.days).toBeCloseTo(-1);
    expect(overallPace([c], today).days).toBeCloseTo(-1);
    expect(c.items).toEqual([]);
  });
  it('keeps the chosen deadline despite new, uncertain or missing upload dates', () => {
    const c = fixtureCourse({
      mode: 'track',
      materialPlan: { trackDeadline: '2026-01-21' },
    });
    c.items[0]!.uploadedOn = null;
    c.items[0]!.uploadUncertain = true;
    expect(calculateProgress(c, today)).toMatchObject({
      deadline: '2026-01-21',
      warnings: [],
      actual: 0.6,
    });
    c.items.push(
      fixtureItem(c.categories[0]!.id, { uploadedOn: '2026-12-31' }),
    );
    expect(calculateProgress(c, today).deadline).toBe('2026-01-21');
  });
  it('retains automatic deadlines for existing courses and restores them when the date is cleared', () => {
    const c = fixtureCourse({ mode: 'track' });
    expect(calculateProgress(c, today).deadline).toBe('2026-01-31');
    c.materialPlan = { trackDeadline: '2026-01-21' };
    expect(calculateProgress(c, today).deadline).toBe('2026-01-21');
    c.materialPlan.trackDeadline = null;
    expect(calculateProgress(c, today).deadline).toBe('2026-01-31');
    c.items[0]!.uploadedOn = null;
    expect(calculateProgress(c, today).status).toBe('missing-deadline');
  });
  it('keeps exam dates and buffers independent when switching planning modes', () => {
    const c = fixtureCourse({
      mode: 'track',
      materialPlan: { trackDeadline: '2026-01-21' },
    });
    expect(examProgram([c], today).entries[0]!.date).toBe('2026-02-07');
    expect(calculateProgress({ ...c, mode: 'exam' }, today).deadline).toBe(
      '2026-01-31',
    );
    expect(calculateProgress(c, today).deadline).toBe('2026-01-21');
  });
  it('validates real dates, handles invalid intervals and respects calendar-day boundaries', () => {
    for (const trackDeadline of [
      '2026-02-30',
      '2026-1-1',
      'not-a-date',
      '1899-12-31',
    ])
      expect(
        courseSchema.safeParse({ ...manual(), materialPlan: { trackDeadline } })
          .success,
      ).toBe(false);
    const c = { ...manual(), mode: 'track' as const };
    c.materialPlan!.trackDeadline = c.startDate;
    expect(calculateProgress(c, today).status).toBe('invalid-interval');
    const leap = {
      ...manual(6, 5),
      mode: 'track' as const,
      startDate: '2028-02-28',
    };
    leap.materialPlan!.trackDeadline = '2028-03-01';
    expect(coursePace(leap, '2028-02-29').days).toBe(0);
    const dst = {
      ...leap,
      startDate: '2026-10-24',
      materialPlan: { ...leap.materialPlan, trackDeadline: '2026-10-26' },
    };
    expect(coursePace(dst, '2026-10-25').days).toBe(0);
  });
  it('does not erase a chosen deadline when counts or weights are reset', () => {
    const c = manual();
    c.materialPlan!.trackDeadline = '2026-01-31';
    expect(resetMaterialPlan(c, 'lectures').materialPlan!.trackDeadline).toBe(
      '2026-01-31',
    );
    expect(
      resetMaterialWeight(setMaterialWeight(c, 'lectures', 2), 'lectures')
        .materialPlan!.trackDeadline,
    ).toBe('2026-01-31');
  });
  it('merges deadline and count edits independently and validates field API values', () => {
    const before = { ...emptyWorkspace(), courses: [manual()] };
    const deadline = structuredClone(before);
    deadline.courses[0]!.materialPlan!.trackDeadline = '2026-01-31';
    const count = structuredClone(before);
    count.courses[0]!.materialPlan!.lectures!.completed = 8;
    const a = applyWorkspaceChanges(before, workspaceChanges(before, deadline));
    const b = applyWorkspaceChanges(
      a.workspace,
      workspaceChanges(before, count),
    );
    expect(b.conflicts).toEqual([]);
    expect(b.workspace.courses[0]!.materialPlan).toMatchObject({
      trackDeadline: '2026-01-31',
      lectures: { completed: 8 },
    });
    const change = workspaceChanges(before, deadline)[0]!;
    // The first edit creates a date field in an existing material plan.
    expect(() =>
      applyWorkspaceChanges(before, [{ ...change, after: '2026-02-30' }]),
    ).toThrow();
  });
});
