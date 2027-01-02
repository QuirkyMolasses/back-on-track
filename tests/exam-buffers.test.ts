import { describe, expect, it } from 'vitest';
import {
  addDays,
  capturePaceHistory,
  coursePace,
  calendarDays,
  materialPaces,
  dailyPaceHistory,
  examBufferPaces,
  planDays,
  dayNumber,
} from '../packages/domain/src/index';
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

describe('buffers of all exams kept free in every plan', () => {
  const buffer = { anchor: 'all-exams' as const, days: 7 };
  const exams = (...dates: string[]) =>
    dates.map((examDate) => fixtureCourse({ examDate }));
  /** The definition itself, counted day by day. */
  const counted = (dates: string[], from: number, to: number, days: number) => {
    const all = dates.map(dayNumber);
    let count = 0;
    for (let day = from; day < to; day++)
      if (
        day < Math.max(...all) &&
        !all.some((exam) => day >= exam - days && day < exam)
      )
        count++;
    return count;
  };

  it.each([
    [['2026-02-07', '2026-02-17']],
    [['2026-02-17', '2026-02-07', '2026-02-10']],
    [['2026-02-07', '2026-02-07']],
  ])(
    'counts the days before the last exam outside every buffer: %j',
    (dates) => {
      const start = dayNumber('2026-01-25');
      for (const days of [0, 1, 7, 14])
        for (let from = start; from < start + 30; from++)
          for (let to = from; to < start + 35; to++)
            expect(
              planDays(exams(...dates), { ...buffer, days })(from, to),
            ).toBe(counted(dates, from, to, days));
    },
  );

  it('shortens the later plan by the earlier buffer and stands still on buffer days', () => {
    const courses = exams('2026-02-07', '2026-02-17');
    const at = (today: string) => examBufferPaces(courses, today, buffer).rows;
    // 40 calendar days until the later learning target, 7 of them the first buffer.
    expect(at(today).map((row) => row.progress.duration)).toEqual([30, 33]);
    expect(at('2026-02-07')[1]!.days).toBe(at('2026-01-31')[1]!.days);
    expect(at('2026-02-08')[1]!.days).toBeCloseTo(
      at('2026-02-07')[1]!.days! - 1,
    );
    expect(at('2026-03-01')[1]!.days).toBe(at('2026-02-10')[1]!.days);
  });

  it('gives the history the same pace and leaves stay-on-track courses alone', () => {
    const courses = [
      ...exams('2026-02-07', '2026-02-17'),
      fixtureCourse({
        mode: 'track',
        examDate: null,
        materialPlan: { trackDeadline: '2026-02-10' },
      }),
    ];
    const entry = capturePaceHistory(
      courses,
      [],
      new Date('2026-02-01T18:00:00Z'),
    );
    const now = examBufferPaces(courses, '2026-02-02', buffer).rows;
    for (const [index, course] of courses.entries())
      expect(
        dailyPaceHistory([entry], '2026-02-02', buffer, course.id)[0]!.days,
      ).toBeCloseTo(now[index]!.days!);
    expect(now[2]!.progress.duration).toBe(40);
  });
});

describe('free days kept out of every plan', () => {
  const dates = ['2026-02-07', '2026-02-17'];
  const exams = () => dates.map((examDate) => fixtureCourse({ examDate }));
  const freeDays = ['2026-01-20', '2026-02-02', '2026-02-09', '2026-02-20'];

  it.each(['each-exam', 'first-exam', 'all-exams'] as const)(
    'counts each day once, also when it lies in a buffer: %s',
    (anchor) => {
      const all = dates.map(dayNumber);
      const free = freeDays.map(dayNumber);
      const start = dayNumber('2026-01-15');
      const between = planDays(exams(), { anchor, days: 7, freeDays });
      for (let from = start; from < start + 40; from++)
        for (let to = from; to < start + 42; to++) {
          let count = 0;
          for (let day = from; day < to; day++)
            if (
              !free.includes(day) &&
              (anchor !== 'all-exams' ||
                (day < Math.max(...all) &&
                  !all.some((exam) => day >= exam - 7 && day < exam)))
            )
              count++;
          expect(between(from, to)).toBe(count);
        }
    },
  );

  it('shortens the plan and lets no pace move on a free day, also when staying on track', () => {
    const courses = [
      ...exams(),
      fixtureCourse({
        mode: 'track',
        examDate: null,
        materialPlan: { trackDeadline: '2026-02-10' },
      }),
    ];
    const buffer = { anchor: 'each-exam' as const, days: 7, freeDays };
    const at = (today: string) => examBufferPaces(courses, today, buffer).rows;
    const plain = examBufferPaces(courses, '2026-01-20', {
      ...buffer,
      freeDays: [],
    }).rows;
    expect(at('2026-01-20').map((row) => row.progress.duration)).toEqual([
      plain[0]!.progress.duration! - 1,
      plain[1]!.progress.duration! - 3,
      plain[2]!.progress.duration! - 3,
    ]);
    for (const index of [0, 1, 2]) {
      const days = (today: string) => at(today)[index]!.days!;
      expect(days('2026-01-21')).toBe(days('2026-01-20'));
      expect(days('2026-01-22')).toBeCloseTo(days('2026-01-21') - 1);
    }
  });

  it('gives the history and the course page the same pace', () => {
    const courses = exams();
    const buffer = { anchor: 'each-exam' as const, days: 7, freeDays };
    const entry = capturePaceHistory(
      courses,
      [],
      new Date('2026-02-02T18:00:00Z'),
    );
    const today = addDays('2026-02-02', 1);
    const now = examBufferPaces(courses, today, buffer).rows;
    for (const [index, course] of courses.entries()) {
      expect(
        dailyPaceHistory([entry], today, buffer, course.id)[0]!.days,
      ).toBeCloseTo(now[index]!.days!);
      expect(
        coursePace(course, today, undefined, calendarDays(freeDays)).days,
      ).toBeCloseTo(now[index]!.days!);
    }
    const planned = fixtureCourse({
      examDate: dates[1],
      items: [],
      categories: [],
      materialPlan: { lectures: { total: 10, completed: 4 } },
    });
    const between = calendarDays(freeDays);
    expect(
      materialPaces(planned, today, undefined, between).lectures.days,
    ).toBeCloseTo(coursePace(planned, today, undefined, between).days!);
  });
});
