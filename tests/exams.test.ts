import { describe, expect, it } from 'vitest';
import { examProgram } from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';

describe('exam program calendar intervals', () => {
  it('orders actual exam dates, includes dates in either study mode and leaves the courses unchanged', () => {
    const courses = [
      fixtureCourse({ name: 'Later', examDate: '2027-02-20', bufferDays: 30 }),
      fixtureCourse({ name: 'First', examDate: '2027-02-05', mode: 'track' }),
      fixtureCourse({ name: 'No date', examDate: null }),
    ];
    const before = structuredClone(courses);
    const program = examProgram(courses, '2027-02-01');
    expect(
      program.entries.map((exam) => [
        exam.name,
        exam.daysFromToday,
        exam.gapToNextDays,
      ]),
    ).toEqual([
      ['First', 4, 15],
      ['Later', 19, null],
    ]);
    expect(program.next?.name).toBe('First');
    expect(program.missingCount).toBe(1);
    expect(courses).toEqual(before);
  });
  it('shows zero calendar days between two exams on the same date', () => {
    const courses = ['Z', 'A'].map((name) =>
      fixtureCourse({ name, examDate: '2027-02-05' }),
    );
    const program = examProgram(courses, '2027-02-05');
    expect(
      program.entries.map((exam) => [
        exam.name,
        exam.daysFromToday,
        exam.gapToNextDays,
      ]),
    ).toEqual([
      ['A', 0, 0],
      ['Z', 0, null],
    ]);
    expect(program.upcomingCount).toBe(2);
  });
  it.each([
    ['2027-03-27', '2027-03-29', 2],
    ['2027-10-30', '2027-11-01', 2],
    ['2028-02-28', '2028-03-01', 2],
    ['2027-12-31', '2028-01-01', 1],
  ])(
    'counts %s to %s as %i days despite DST, leap days or year changes',
    (first, second, gap) => {
      expect(
        examProgram(
          [
            fixtureCourse({ examDate: first }),
            fixtureCourse({ examDate: second }),
          ],
          first,
        ).entries[0]!.gapToNextDays,
      ).toBe(gap);
    },
  );
  it('can include past exams without treating them as the next exam', () => {
    const courses = [
      fixtureCourse({ name: 'Past', examDate: '2027-02-01' }),
      fixtureCourse({ name: 'Today', examDate: '2027-02-05' }),
      fixtureCourse({ name: 'Future', examDate: '2027-02-08' }),
    ];
    expect(
      examProgram(courses, '2027-02-05').entries.map((exam) => exam.name),
    ).toEqual(['Today', 'Future']);
    const all = examProgram(courses, '2027-02-05', true);
    expect(all.entries.map((exam) => exam.gapToNextDays)).toEqual([4, 3, null]);
    expect(all.next?.name).toBe('Today');
    expect(all.pastCount).toBe(1);
    expect(all.upcomingCount).toBe(2);
  });
  it('handles an empty schedule, missing dates and a schedule entirely in the past', () => {
    expect(examProgram([], '2027-02-05')).toMatchObject({
      entries: [],
      next: null,
      missingCount: 0,
    });
    expect(
      examProgram([fixtureCourse({ examDate: null })], '2027-02-05'),
    ).toMatchObject({ entries: [], next: null, missingCount: 1 });
    expect(
      examProgram([fixtureCourse({ examDate: '2027-02-01' })], '2027-02-05'),
    ).toMatchObject({
      entries: [],
      next: null,
      pastCount: 1,
      upcomingCount: 0,
    });
  });
});
