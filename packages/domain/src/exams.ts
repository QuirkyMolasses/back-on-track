import type { Course } from './model';
import { dayNumber } from './dates';

/** Actual exam dates and calendar-day intervals, independent of learning buffers and DST. */
export function examProgram(
  courses: Pick<Course, 'id' | 'name' | 'examDate'>[],
  today: string,
  includePast = false,
) {
  const current = dayNumber(today);
  const scheduled = courses
    .filter((course) => course.examDate !== null)
    .map((course) => ({
      id: course.id,
      name: course.name,
      date: course.examDate!,
      daysFromToday: dayNumber(course.examDate!) - current,
    }))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.name.localeCompare(b.name, 'de') ||
        a.id.localeCompare(b.id),
    );
  const visible = scheduled.filter(
    (exam) => includePast || exam.daysFromToday >= 0,
  );
  return {
    entries: visible.map((exam, index) => ({
      ...exam,
      gapToNextDays: visible[index + 1]
        ? dayNumber(visible[index + 1]!.date) - dayNumber(exam.date)
        : null,
    })),
    next: scheduled.find((exam) => exam.daysFromToday >= 0) ?? null,
    upcomingCount: scheduled.filter((exam) => exam.daysFromToday >= 0).length,
    pastCount: scheduled.filter((exam) => exam.daysFromToday < 0).length,
    missingCount: courses.filter((course) => course.examDate === null).length,
  };
}
