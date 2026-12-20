import { describe, expect, it } from 'vitest';
import {
  capturePaceHistory,
  dailyPaceHistory,
  type PaceHistoryEntry,
} from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';

const buffer = { anchor: 'each-exam' as const, days: 7 };
function entry(date = '2026-01-10', completion = 5) {
  return capturePaceHistory(
    [
      fixtureCourse({
        ects: 6,
        items: [],
        categories: [],
        materialPlan: {
          lectures: { total: 10, completed: completion, weight: 2 },
        },
      }),
    ],
    [],
    new Date(`${date}T18:00:00Z`),
  );
}

describe('end-of-day historical pace', () => {
  it('uses the final state each day, carries it forward, omits today and does not invent earlier history', () => {
    const first = entry();
    const morning = {
      ...first,
      capturedAt: '2026-01-10T08:00:00Z',
      courses: first.courses.map((c) => ({ ...c, actual: 0.2 })),
    };
    const later = {
      ...first,
      date: '2026-01-12',
      capturedAt: '2026-01-12T22:00:00Z',
      courses: first.courses.map((c) => ({ ...c, actual: 0.8 })),
    };
    const today = {
      ...later,
      date: '2026-01-13',
      capturedAt: '2026-01-13T10:00:00Z',
      courses: later.courses.map((c) => ({ ...c, actual: 1 })),
    };
    const days = dailyPaceHistory(
      [today, first, later, morning],
      '2026-01-13',
      buffer,
    );
    expect(days.map((day) => day.date)).toEqual([
      '2026-01-10',
      '2026-01-11',
      '2026-01-12',
    ]);
    days.forEach((day, i) => expect(day.days).toBeCloseTo([5, 4, 12][i]!));
    expect(days.map((day) => day.carriedForward)).toEqual([false, true, false]);
  });
  it('recalculates each buffer with historical dates and ECTS without mutating recorded history', () => {
    const snapshot = entry();
    const second = {
      ...snapshot.courses[0]!,
      id: crypto.randomUUID(),
      examDate: '2026-02-17',
      ects: 3,
      actual: 0.25,
    };
    snapshot.courses.push(second);
    const before = structuredClone(snapshot);
    const daily = (anchor: 'each-exam' | 'first-exam', days: number) =>
      dailyPaceHistory([snapshot], '2026-01-11', { anchor, days })[0]!;
    expect(daily('each-exam', 7).days).toBeCloseTo(10 / 3);
    expect(daily('first-exam', 7).days).toBeCloseTo(2.5);
    expect(daily('each-exam', 14).days).toBeCloseTo(5 / 12);
    expect(daily('first-exam', 14).days).toBeCloseTo(-5 / 12);
    expect(daily('each-exam', 7)).toMatchObject({
      ects: 9,
      included: 2,
      total: 2,
    });
    expect(snapshot).toEqual(before);
  });
  it('uses the first exam known on each historical day, even when filtering another course', () => {
    const snapshot = entry();
    const second = {
      ...snapshot.courses[0]!,
      id: crypto.randomUUID(),
      examDate: '2026-02-17',
      actual: 0.25,
    };
    snapshot.courses.push(second);
    expect(
      dailyPaceHistory(
        [snapshot],
        '2026-01-11',
        { anchor: 'first-exam', days: 7 },
        second.id,
      )[0]!.days,
    ).toBeCloseTo(-2.5);
    const later = structuredClone(snapshot);
    later.date = '2026-01-11';
    later.capturedAt = '2026-01-11T22:00:00Z';
    later.courses[0]!.examDate = '2026-02-21';
    const days = dailyPaceHistory(
      [snapshot, later],
      '2026-01-12',
      { anchor: 'first-exam', days: 7 },
      second.id,
    );
    expect(days[0]!.days).toBeCloseTo(-2.5);
    expect(days[1]!.days).toBeCloseTo(-1);
  });
  it('keeps track-mode learning deadlines independent of comparison buffers', () => {
    const snapshot = capturePaceHistory(
      [
        fixtureCourse({
          mode: 'track',
          ects: 6,
          items: [],
          categories: [],
          materialPlan: {
            trackDeadline: '2026-01-31',
            lectures: { total: 10, completed: 2.5 },
          },
        }),
      ],
      [],
      new Date('2026-01-10T22:00:00Z'),
    );
    const a = dailyPaceHistory([snapshot], '2026-01-11', buffer);
    const b = dailyPaceHistory([snapshot], '2026-01-11', {
      anchor: 'first-exam',
      days: 730,
    });
    expect(a[0]!.days).toBeCloseTo(-2.5);
    expect(b).toEqual(a);
  });
  it('preserves past progress, weights, credits and active course membership when plans change', () => {
    const snapshot = entry();
    const next: PaceHistoryEntry = {
      ...snapshot,
      date: '2026-01-11',
      capturedAt: '2026-01-11T20:00:00Z',
      courses: [],
    };
    const days = dailyPaceHistory([snapshot, next], '2026-01-13', buffer);
    expect(days[0]!.days).toBeCloseTo(5);
    expect(days.slice(1).map((day) => day.days)).toEqual([null, null]);
    expect(snapshot.courses[0]).toMatchObject({
      actual: 0.5,
      ects: 6,
      examDate: '2026-02-07',
    });
  });
  it('reports unavailable data as gaps and allows per-course pace without ECTS', () => {
    const snapshot = entry();
    snapshot.courses[0]!.ects = null;
    expect(dailyPaceHistory([snapshot], '2026-01-11', buffer)[0]).toMatchObject(
      { days: null, incomplete: true, ects: 0 },
    );
    expect(
      dailyPaceHistory(
        [snapshot],
        '2026-01-11',
        buffer,
        snapshot.courses[0]!.id,
      )[0]!.days,
    ).toBeCloseTo(5);
    snapshot.courses[0]!.actual = null;
    expect(
      dailyPaceHistory(
        [snapshot],
        '2026-01-11',
        buffer,
        snapshot.courses[0]!.id,
      )[0]!.days,
    ).toBeNull();
    expect(dailyPaceHistory([], '2026-01-11', buffer)).toEqual([]);
    expect(
      dailyPaceHistory([entry('2026-01-11')], '2026-01-11', buffer),
    ).toEqual([]);
  });
  it('uses Berlin calendar days across UTC midnight and DST without changing the length of a study day', () => {
    const course = fixtureCourse({
      ects: 6,
      startDate: '2026-10-24',
      examDate: '2026-10-28',
      bufferDays: 0,
      items: [],
      categories: [],
      materialPlan: { lectures: { total: 10, completed: 5 } },
    });
    const snapshot = capturePaceHistory(
      [course],
      [],
      new Date('2026-10-24T22:30:00Z'),
    );
    expect(snapshot.date).toBe('2026-10-25');
    const days = dailyPaceHistory([snapshot], '2026-10-27', {
      anchor: 'each-exam',
      days: 0,
    });
    expect(days.map((day) => day.days)).toEqual([0, -1]);
  });
  it.each([-1, 1.5, 731, NaN, Infinity])(
    'rejects invalid comparison buffer %s',
    (days) => {
      expect(() =>
        dailyPaceHistory([entry()], '2026-01-11', {
          anchor: 'each-exam',
          days,
        }),
      ).toThrow();
    },
  );
});
