import { z } from 'zod';
import { dateSchema, courseSchema, emptyWorkspace, type Course } from './model';
import type { StoredDocument } from './integration';
import { storedDocumentSchema } from './api';
import { addDays, dayNumber, todayInBerlin } from './dates';
import { calculateProgress, signedPaceDays } from './progress';
import { calendarDays, planDays, type ExamBuffer } from './exam-buffers';
import { pomodoroSnapshotSchema, completedWorkMeasurement } from './pomodoro';

export const paceHistoryInputsSchema = z.object({
  courses: z.array(courseSchema).max(500),
  documents: z.array(storedDocumentSchema),
});
export const rawPaceHistoryEntrySchema = paceHistoryInputsSchema.extend({
  date: dateSchema,
  capturedAt: z.string().datetime(),
});
export type RawPaceHistoryEntry = z.infer<typeof rawPaceHistoryEntrySchema>;
export const replayedWorkSchema = z.object({
  weight: z.number().finite().nullable(),
  reason: z.enum(['baseline', 'missing-inputs', 'missing-ects']).optional(),
});
export type ReplayedWorkDay = z.infer<typeof replayedWorkSchema> & {
  date: string;
};

export const paceHistoryCourseSchema = z.object({
  id: z.string().uuid(),
  name: z.string().max(300),
  startDate: dateSchema,
  examDate: dateSchema.nullable(),
  mode: z.enum(['exam', 'track']),
  ects: z.number().finite().min(0).max(60).nullable(),
  actual: z.number().finite().min(0).max(1).nullable(),
  deadline: dateSchema.nullable(),
});
export const paceHistoryEntrySchema = z.object({
  date: dateSchema,
  capturedAt: z.string().datetime(),
  courses: z.array(paceHistoryCourseSchema).max(500),
  inputs: paceHistoryInputsSchema.optional(),
  recalculatedWork: replayedWorkSchema.optional(),
});
export const paceHistoryPageSchema = z.object({
  study: pomodoroSnapshotSchema.optional(),
  entries: z.array(paceHistoryEntrySchema),
  nextBefore: dateSchema.nullable(),
});
export type PaceHistoryEntry = z.infer<typeof paceHistoryEntrySchema>;

/** Preserve the progress and planning inputs known at capture time. */
export function capturePaceHistory(
  courses: Course[],
  documents?: StoredDocument[],
  now = new Date(),
  preserveInputs = false,
): PaceHistoryEntry {
  return {
    date: todayInBerlin(now),
    capturedAt: now.toISOString(),
    ...(preserveInputs
      ? {
          inputs: {
            courses: structuredClone(courses),
            documents: structuredClone(documents ?? []),
          },
        }
      : {}),
    courses: courses.map((course) => {
      const progress = calculateProgress(course, todayInBerlin(now), documents);
      return {
        id: course.id,
        name: course.name,
        startDate: course.startDate,
        examDate: course.examDate,
        mode: course.mode,
        ects: course.ects ?? null,
        actual:
          progress.actual === null
            ? null
            : Math.min(1, Math.max(0, progress.actual)),
        deadline: progress.deadline,
      };
    }),
  };
}

/** Recompute a day's net work from saved inputs, never from a previously computed output. */
export function replayPaceHistoryEntry(
  current: RawPaceHistoryEntry,
  previous: RawPaceHistoryEntry | null,
): PaceHistoryEntry {
  const compact = {
    ...capturePaceHistory(
      current.courses,
      current.documents,
      new Date(current.capturedAt),
    ),
    date: current.date,
  };
  if (!previous)
    return {
      ...compact,
      recalculatedWork: { weight: null, reason: 'baseline' },
    };
  const oldIds = new Set(previous.courses.map((course) => course.id));
  if (
    current.courses.some(
      (course) =>
        !oldIds.has(course.id) &&
        (calculateProgress(course, current.date, current.documents).actual ??
          0) > 0,
    )
  )
    return {
      ...compact,
      recalculatedWork: { weight: null, reason: 'baseline' },
    };
  const work = completedWorkMeasurement(
    { ...emptyWorkspace(), courses: previous.courses },
    { ...emptyWorkspace(), courses: current.courses },
    current.documents,
  );
  return {
    ...compact,
    recalculatedWork: work.incomplete
      ? { weight: null, reason: 'missing-ects' }
      : { weight: work.weight },
  };
}

export function replayLocalPaceHistory(
  entries: PaceHistoryEntry[],
): PaceHistoryEntry[] {
  let previous: PaceHistoryEntry | null = null;
  const finalStates = new Map<string, PaceHistoryEntry>();
  for (const entry of [...entries].sort((a, b) =>
    a.capturedAt.localeCompare(b.capturedAt),
  ))
    finalStates.set(entry.date, entry);
  return [...finalStates.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((entry) => {
      const result =
        entry.inputs && (!previous || previous.inputs)
          ? replayPaceHistoryEntry(
              { ...entry, ...entry.inputs },
              previous?.inputs ? { ...previous, ...previous.inputs } : null,
            )
          : {
              ...entry,
              recalculatedWork: {
                weight: null,
                reason: 'missing-inputs' as const,
              },
            };
      previous = entry;
      return result;
    });
}

export function dailyReplayedWork(
  entries: PaceHistoryEntry[],
  today: string,
): ReplayedWorkDay[] {
  const byDate = new Map<string, PaceHistoryEntry>();
  for (const entry of [...entries].sort((a, b) =>
    a.capturedAt.localeCompare(b.capturedAt),
  ))
    if (entry.date < today) byDate.set(entry.date, entry);
  const first = [...byDate.keys()].sort()[0];
  if (!first) return [];
  const days: ReplayedWorkDay[] = [];
  for (let date = first; date < today; date = addDays(date, 1)) {
    const entry = byDate.get(date);
    days.push({
      date,
      ...(entry
        ? (entry.recalculatedWork ?? {
            weight: null,
            reason: 'missing-inputs' as const,
          })
        : { weight: 0 }),
    });
  }
  return days;
}

export interface DailyPace {
  date: string;
  days: number | null;
  ects: number;
  included: number;
  total: number;
  incomplete: boolean;
  carriedForward: boolean;
}

/** Last saved state per Berlin day, evaluated at the following midnight. */
export function dailyPaceHistory(
  entries: PaceHistoryEntry[],
  today: string,
  buffer: ExamBuffer,
  courseId?: string,
): DailyPace[] {
  dateSchema.parse(today);
  if (!Number.isInteger(buffer.days) || buffer.days < 0 || buffer.days > 730)
    throw new Error('Buffer must be a whole number between 0 and 730.');
  const byDate = new Map<string, PaceHistoryEntry>();
  for (const entry of [...entries].sort((a, b) =>
    a.capturedAt.localeCompare(b.capturedAt),
  ))
    if (entry.date < today) byDate.set(entry.date, entry);
  const dates = [...byDate.keys()].sort();
  if (!dates.length) return [];
  const days: DailyPace[] = [];
  let state = byDate.get(dates[0]!)!;
  for (let date = dates[0]!; date < today; date = addDays(date, 1)) {
    state = byDate.get(date) ?? state;
    const firstExam =
      state.courses
        .filter((course) => course.mode === 'exam' && course.examDate)
        .map((course) => course.examDate!)
        .sort()[0] ?? null;
    const between = planDays(state.courses, buffer);
    const unbuffered = calendarDays(buffer.freeDays);
    const courses = state.courses.filter(
      (course) => !courseId || course.id === courseId,
    );
    let weighted = 0,
      ects = 0,
      included = 0,
      incomplete = false;
    for (const course of courses) {
      let deadline = course.deadline;
      if (course.mode === 'exam') {
        const exam =
          buffer.anchor === 'first-exam' ? firstExam : course.examDate;
        try {
          deadline = exam ? addDays(exam, -buffer.days) : null;
        } catch {
          deadline = null;
        }
      }
      const planned = (until: string) =>
        (course.mode === 'exam' ? between : unbuffered)(
          dayNumber(course.startDate),
          dayNumber(until),
        );
      const duration = deadline ? planned(deadline) : 0;
      if (
        course.actual === null ||
        !deadline ||
        duration <= 0 ||
        (!courseId && !(course.ects && course.ects > 0))
      ) {
        if (courseId || course.ects !== 0) incomplete = true;
        continue;
      }
      weighted +=
        signedPaceDays(course.actual, duration, planned(addDays(date, 1))) *
        (courseId ? 1 : course.ects!);
      ects += course.ects ?? 0;
      included++;
    }
    days.push({
      date,
      days: included > 0 ? weighted / (courseId ? included : ects) : null,
      ects,
      included,
      total: courses.length,
      incomplete,
      carriedForward: state.date !== date,
    });
  }
  return days;
}
