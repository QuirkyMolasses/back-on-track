import type { Category, Course, LearningItem } from './model';
import { addDays, dayNumber } from './dates';
import { isExcludedSolutionItem, isSolutionDocument } from './document-filters';
import {
  materialPlanningStats,
  type MaterialProgressKind,
} from './material-summary';
import type { StoredDocument } from './integration';
import { MATERIAL_PROGRESS_KINDS } from './material-kinds';
export type ProgressStatus =
  | 'empty'
  | 'missing-deadline'
  | 'invalid-interval'
  | 'scheduled'
  | 'active'
  | 'overdue'
  | 'completed';
export interface Progress {
  status: ProgressStatus;
  actual: number | null;
  expected: number | null;
  daysDelta: number | null;
  overdueDays: number;
  duration: number | null;
  deadline: string | null;
  totalWeight: number;
  completedWeight: number;
  count: number;
  warnings: string[];
}
/** Learning time keeps advancing after the target; progress bars still stop at 100%. */
export function signedPaceDays(
  actual: number,
  duration: number,
  elapsed: number,
) {
  return actual * duration - Math.max(0, elapsed);
}
export function workload(items: LearningItem[], categories: Category[]) {
  const weights = new Map(categories.map((c) => [c.id, c.weight]));
  let totalWeight = 0,
    completedWeight = 0,
    count = 0;
  for (const item of items) {
    if (
      !item.relevant ||
      isExcludedSolutionItem(item) ||
      isSolutionDocument(item)
    )
      continue;
    const weight = item.weightOverride ?? weights.get(item.categoryId) ?? 0;
    totalWeight += weight;
    completedWeight += weight * item.completion;
    if (weight > 0) count++;
  }
  return {
    totalWeight,
    completedWeight,
    count,
    actual: totalWeight > 0 ? completedWeight / totalWeight : null,
  };
}
export function calculateProgress(
  course: Course,
  today: string,
  documents?: StoredDocument[],
  /** Days for the plan between two days; every calendar day unless given. */
  between = (from: number, to: number) => to - from,
): Progress {
  const current = dayNumber(today);
  let work = workload(course.items, course.categories);
  if (MATERIAL_PROGRESS_KINDS.some((kind) => course.materialPlan?.[kind])) {
    const stats = Object.values(materialPlanningStats(course, documents));
    const totalWeight = stats.reduce(
      (sum, group) => sum + group.totalWeight,
      0,
    );
    const completedWeight = stats.reduce(
      (sum, group) => sum + group.completedWeight,
      0,
    );
    work = {
      totalWeight,
      completedWeight,
      count: stats.reduce((sum, group) => sum + group.total, 0),
      actual: totalWeight > 0 ? completedWeight / totalWeight : null,
    };
  }
  const relevant = course.items.filter(
    (i) => i.relevant && !isExcludedSolutionItem(i) && !isSolutionDocument(i),
  );
  const uploads = relevant
    .flatMap((i) => (i.uploadedOn ? [i.uploadedOn] : []))
    .sort();
  const latest = uploads.at(-1);
  let deadline: string | null = null;
  let invalidDeadline = false;
  try {
    deadline =
      course.mode === 'exam'
        ? course.examDate
          ? addDays(course.examDate, -course.bufferDays)
          : null
        : (course.materialPlan?.trackDeadline ??
          (latest ? addDays(latest, course.followUpDays) : null));
  } catch {
    // A valid input at the supported calendar boundary may overflow after an offset.
    invalidDeadline = true;
  }
  const warnings: string[] = [];
  if (
    course.mode === 'track' &&
    !course.materialPlan?.trackDeadline &&
    relevant.some((i) => !i.uploadedOn || i.uploadUncertain)
  )
    warnings.push('missing-upload-dates');
  const result: Progress = {
    ...work,
    status: 'empty',
    expected: null,
    daysDelta: null,
    overdueDays: 0,
    duration: null,
    deadline,
    warnings,
  };
  if (work.actual === null) return result;
  if (invalidDeadline) return { ...result, status: 'invalid-interval' };
  if (!deadline) return { ...result, status: 'missing-deadline' };
  const start = dayNumber(course.startDate),
    end = dayNumber(deadline),
    duration = between(start, end);
  const elapsed = between(start, current);
  if (duration <= 0) return { ...result, status: 'invalid-interval', duration };
  const expected = Math.min(1, Math.max(0, elapsed / duration));
  const overdueDays = Math.max(0, current - end);
  const status =
    work.actual >= 1
      ? 'completed'
      : current > end
        ? 'overdue'
        : current < start
          ? 'scheduled'
          : 'active';
  return {
    ...result,
    status,
    expected,
    duration,
    overdueDays,
    daysDelta: signedPaceDays(work.actual, duration, elapsed),
  };
}

/** Signed pace includes elapsed days after the deadline, even at full completion. */
export function coursePace(
  course: Course,
  today: string,
  documents?: StoredDocument[],
  between?: (from: number, to: number) => number,
) {
  const progress = calculateProgress(course, today, documents, between);
  return {
    progress,
    days: progress.daysDelta,
  };
}

export function materialPaces(
  course: Course,
  today: string,
  documents?: StoredDocument[],
  between = (from: number, to: number) => to - from,
) {
  const { progress } = coursePace(course, today, documents, between);
  const stats = materialPlanningStats(course, documents);
  return Object.fromEntries(
    Object.entries(stats).map(([kind, stat]) => [
      kind,
      {
        ...stat,
        days:
          stat.totalWeight > 0 &&
          progress.duration &&
          progress.duration > 0 &&
          progress.expected !== null
            ? signedPaceDays(
                stat.equivalent / stat.total,
                progress.duration,
                between(dayNumber(course.startDate), dayNumber(today)),
              )
            : null,
      },
    ]),
  ) as Record<
    MaterialProgressKind,
    {
      total: number;
      equivalent: number;
      totalWeight: number;
      completedWeight: number;
      unitWeight: number;
      days: number | null;
    }
  >;
}

export function overallPace(
  courses: Course[],
  today: string,
  documents?: StoredDocument[],
) {
  return weightedPace(
    courses.map((course) => {
      const { days } = coursePace(course, today, documents);
      return { course, days };
    }),
  );
}

/** ECTS-weighted mean of already calculated course paces, including buffer scenarios. */
export function weightedPace(paces: { course: Course; days: number | null }[]) {
  const rows = paces.map(({ course, days }) => ({
    course,
    days,
    included: days !== null && (course.ects ?? 0) > 0,
  }));
  const included = rows.filter((row) => row.included);
  const ects = included.reduce((sum, row) => sum + row.course.ects!, 0);
  return {
    days:
      ects > 0
        ? included.reduce((sum, row) => sum + row.days! * row.course.ects!, 0) /
          ects
        : null,
    ects,
    rows,
    incomplete: rows.some((row) => row.course.ects !== 0 && !row.included),
  };
}
