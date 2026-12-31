import type { Course } from './model';
import type { StoredDocument } from './integration';
import { dayNumber } from './dates';
import { coursePace } from './progress';

export type ExamBuffer = {
  /** `all-exams`: like `each-exam`, and no course's plan uses any exam's buffer. */
  anchor: 'each-exam' | 'first-exam' | 'all-exams';
  days: number;
};

/**
 * How many days between two days are time for the plan: every calendar day, or
 * for `all-exams` those before the last exam that lie in no exam's buffer.
 */
export function planDays(
  courses: { mode: Course['mode']; examDate: string | null }[],
  buffer: ExamBuffer,
) {
  if (buffer.anchor !== 'all-exams')
    return (from: number, to: number) => to - from;
  const exams = courses
    .flatMap((course) =>
      course.mode === 'exam' && course.examDate
        ? [dayNumber(course.examDate)]
        : [],
    )
    .sort((a, b) => a - b);
  return (from: number, to: number) => {
    const end = Math.min(to, exams.at(-1) ?? to);
    // Overlapping buffers count once: each begins at the exam before at the earliest.
    const buffered = exams.reduce(
      (sum, exam, index) =>
        sum +
        Math.max(
          0,
          Math.min(end, exam) -
            Math.max(from, exam - buffer.days, exams[index - 1] ?? -Infinity),
        ),
      0,
    );
    return Math.max(0, end - from) - buffered;
  };
}

/** Compare learning targets without changing the courses' saved exam dates or buffers. */
export function examBufferPaces(
  courses: Course[],
  today: string,
  buffer: ExamBuffer,
  documents?: StoredDocument[],
) {
  if (!Number.isInteger(buffer.days) || buffer.days < 0 || buffer.days > 730)
    throw new Error('Buffer must be a whole number between 0 and 730.');
  // Keep the first exam fixed even after it passes, so an unmet target stays visible.
  const firstExamDate =
    courses
      .filter((course) => course.mode === 'exam')
      .flatMap((course) => (course.examDate ? [course.examDate] : []))
      .sort()[0] ?? null;
  const between = planDays(courses, buffer);
  return {
    firstExamDate,
    rows: courses.map((course) => ({
      course,
      ...coursePace(
        course.mode === 'exam'
          ? {
              ...course,
              examDate:
                buffer.anchor === 'first-exam'
                  ? firstExamDate
                  : course.examDate,
              bufferDays: buffer.days,
            }
          : course,
        today,
        documents,
        course.mode === 'exam' ? between : undefined,
      ),
    })),
  };
}
