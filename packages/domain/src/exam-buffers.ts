import type { Course } from './model';
import type { StoredDocument } from './integration';
import { coursePace } from './progress';

export type ExamBuffer = {
  anchor: 'each-exam' | 'first-exam';
  days: number;
};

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
      ),
    })),
  };
}
