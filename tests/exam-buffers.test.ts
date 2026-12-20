import { describe, expect, it } from 'vitest';
import { examBufferPaces } from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';

const today = '2026-01-16';

describe('overview exam buffer comparisons', () => {
  const courses = () => [
    fixtureCourse({ name: 'First', examDate: '2026-02-07' }),
    fixtureCourse({ name: 'Later', examDate: '2026-02-17' }),
  ];

  it.each([
    ['each-exam', 7, ['2026-01-31', '2026-02-10'], [3, 9]],
    ['first-exam', 7, ['2026-01-31', '2026-01-31'], [3, 3]],
    ['each-exam', 14, ['2026-01-24', '2026-02-03'], [-1.2, 4.8]],
    ['first-exam', 14, ['2026-01-24', '2026-01-24'], [-1.2, -1.2]],
  ] as const)('uses %s with %i days', (anchor, days, deadlines, paces) => {
    const source = courses();
    const original = structuredClone(source);
    const result = examBufferPaces(source, today, { anchor, days });
    expect(result.rows.map((row) => row.progress.deadline)).toEqual(deadlines);
    result.rows.forEach((row, index) => {
      expect(row.days).toBeCloseTo(paces[index]!);
      expect(row.course).toBe(source[index]);
    });
    expect(source).toEqual(original);
  });

  it('finds the earliest exam regardless of course order and keeps a passed first exam', () => {
    const result = examBufferPaces(courses().reverse(), '2026-02-08', {
      anchor: 'first-exam',
      days: 7,
    });
    expect(result.firstExamDate).toBe('2026-02-07');
    for (const row of result.rows) {
      expect(row.progress.deadline).toBe('2026-01-31');
      expect(row.progress.status).toBe('overdue');
      expect(row.days).toBeLessThan(0);
    }
  });

  it('allows an undated exam course to share the first exam target', () => {
    const source = [...courses(), fixtureCourse({ examDate: null })];
    expect(
      examBufferPaces(source, today, { anchor: 'each-exam', days: 7 }).rows[2]!
        .days,
    ).toBeNull();
    expect(
      examBufferPaces(source, today, { anchor: 'first-exam', days: 7 }).rows[2]!
        .days,
    ).toBeCloseTo(3);
    const undated = examBufferPaces([source[2]!], today, {
      anchor: 'first-exam',
      days: 7,
    });
    expect(undated.firstExamDate).toBeNull();
    expect(undated.rows[0]!.days).toBeNull();
  });

  it('preserves track deadlines and excludes their exam dates from the shared anchor', () => {
    const track = fixtureCourse({
      mode: 'track',
      examDate: '2026-01-01',
      materialPlan: { trackDeadline: '2026-02-10' },
    });
    const result = examBufferPaces([...courses(), track], today, {
      anchor: 'first-exam',
      days: 7,
    });
    expect(result.firstExamDate).toBe('2026-02-07');
    expect(result.rows[2]!.progress.deadline).toBe('2026-02-10');
    expect(result.rows[2]!.days).toBeCloseTo(9);
  });

  it('handles zero buffers, leap days and invalid learning intervals', () => {
    const leap = fixtureCourse({
      startDate: '2028-02-01',
      examDate: '2028-03-07',
    });
    expect(
      examBufferPaces([leap], '2028-02-10', { anchor: 'each-exam', days: 7 })
        .rows[0]!.progress.deadline,
    ).toBe('2028-02-29');
    expect(
      examBufferPaces(courses(), today, { anchor: 'each-exam', days: 0 })
        .rows[0]!.progress.deadline,
    ).toBe('2026-02-07');
    const invalid = examBufferPaces(courses(), today, {
      anchor: 'first-exam',
      days: 60,
    });
    expect(invalid.rows[0]!.progress.status).toBe('invalid-interval');
    expect(invalid.rows[0]!.days).toBeNull();
  });

  it.each([-1, 731, 0.5, NaN])('rejects invalid buffer %s', (days) => {
    expect(() =>
      examBufferPaces(courses(), today, { anchor: 'each-exam', days }),
    ).toThrow();
  });
});
