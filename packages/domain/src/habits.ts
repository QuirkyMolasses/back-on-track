import { z } from 'zod';
import { dateSchema } from './model';
import { addDays, dayNumber } from './dates';
import type { ExamBuffer } from './exam-buffers';
import { dailyPaceHistory, type PaceHistoryEntry } from './statistics';

export const habitProgramSchema = z.object({
  option: z.enum(['week-each', 'week-first', 'days-each', 'days-first']),
  customDays: z.number().int().min(0).max(730),
});
export type HabitProgram = z.infer<typeof habitProgramSchema>;
export const habitProgramOptions = habitProgramSchema.shape.option.options;
/** Statistics compares more: its choice stays on the device, while the database checks the program's options. */
export const bufferScenarioSchema = habitProgramSchema.extend({
  option: z.enum([...habitProgramOptions, 'days-plan']),
});
export type BufferScenario = z.infer<typeof bufferScenarioSchema>;
export const bufferScenarioOptions = bufferScenarioSchema.shape.option.options;
export const habitProgramBuffer = (
  program?: BufferScenario | null,
  freeDays?: string[],
): ExamBuffer => ({
  anchor: program?.option.endsWith('-first')
    ? 'first-exam'
    : program?.option === 'days-plan'
      ? 'all-exams'
      : 'each-exam',
  days: program?.option.startsWith('days-') ? program.customDays : 7,
  freeDays,
});

export const habitColors = [
  'sage',
  'blue',
  'amber',
  'rose',
  'violet',
  'teal',
] as const;
const habitFields = {
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(200),
  color: z.enum(habitColors),
  startDate: dateSchema,
  hideWhenBehind: z.boolean().optional(),
};
export const habitSchema = z
  .object({
    ...habitFields,
    completedDays: z.array(dateSchema).max(100000),
    autoFrozenDays: z.array(dateSchema).max(100000).optional(),
    freezeCheckedThrough: dateSchema.nullable().optional(),
  })
  .strict();
export type Habit = z.infer<typeof habitSchema>;
export const habitsSnapshotSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    habits: z.array(habitSchema).max(100),
    vacationDays: z.array(dateSchema).max(100000),
    /** Days without learning, chosen with the exams; habits go on. */
    freeDays: z.array(dateSchema).max(100000).optional(),
    program: habitProgramSchema.nullable().optional(),
  })
  .superRefine((state, ctx) => {
    if (new Set(state.habits.map((h) => h.id)).size !== state.habits.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate habit IDs' });
  });
export type HabitsSnapshot = z.infer<typeof habitsSnapshotSchema>;
export const emptyHabits = (): HabitsSnapshot => ({
  revision: 0,
  habits: [],
  vacationDays: [],
});
const editFields = z
  .object({
    name: habitFields.name.optional(),
    color: habitFields.color.optional(),
    startDate: dateSchema.optional(),
    hideWhenBehind: z.boolean().optional(),
  })
  .strict();
export const habitActionSchema = z.discriminatedUnion('type', [
  z
    .object({ type: z.literal('program'), program: habitProgramSchema })
    .strict(),
  z
    .object({
      type: z.literal('create'),
      habit: z.object(habitFields).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('edit'),
      habitId: habitFields.id,
      fields: editFields,
    })
    .strict(),
  z.object({ type: z.literal('delete'), habitId: habitFields.id }).strict(),
  z
    .object({
      type: z.literal('completion'),
      habitId: habitFields.id,
      date: dateSchema,
      done: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal('vacation'),
      start: dateSchema,
      end: dateSchema,
      vacation: z.boolean(),
    })
    .strict(),
  z
    .object({
      type: z.literal('free'),
      start: dateSchema,
      end: dateSchema,
      free: z.boolean(),
    })
    .strict(),
]);
export const habitRequestSchema = z
  .object({ requestId: z.string().uuid(), action: habitActionSchema })
  .strict();
export type HabitAction = z.infer<typeof habitActionSchema>;
export function validateHabitAction(action: HabitAction, today: string) {
  if (action.type === 'completion' && action.date > today)
    throw new Error('future_completion');
  if (
    (action.type === 'vacation' || action.type === 'free') &&
    (action.start > action.end ||
      dayNumber(action.end) - dayNumber(action.start) > 3660)
  )
    throw new Error('invalid_vacation_range');
}
/** `days` with every day of the action's range added or removed. */
function withRange(
  days: string[],
  { start, end }: { start: string; end: string },
  add: boolean,
) {
  const dates = new Set(days);
  for (let day = dayNumber(start); day <= dayNumber(end); day++) {
    const date = new Date(day * 86400000).toISOString().slice(0, 10);
    if (add) dates.add(date);
    else dates.delete(date);
  }
  return [...dates].sort();
}
/** Explicit set operations stay idempotent across retries and independent device edits. */
export function applyHabitAction(
  snapshot: HabitsSnapshot,
  action: HabitAction,
  today: string,
): HabitsSnapshot {
  validateHabitAction(action, today);
  const next = structuredClone(snapshot);
  if (action.type === 'program') next.program = action.program;
  else if (action.type === 'create') {
    if (!next.habits.some((habit) => habit.id === action.habit.id)) {
      if (next.habits.length >= 100) throw new Error('habit_limit');
      next.habits.push({
        ...action.habit,
        completedDays: [],
        ...(action.habit.hideWhenBehind
          ? { freezeCheckedThrough: addDays(today, -1), autoFrozenDays: [] }
          : {}),
      });
    }
  } else if (action.type === 'delete')
    next.habits = next.habits.filter((habit) => habit.id !== action.habitId);
  else if (action.type === 'vacation')
    next.vacationDays = withRange(next.vacationDays, action, action.vacation);
  else if (action.type === 'free')
    next.freeDays = withRange(next.freeDays ?? [], action, action.free);
  else {
    const habit = next.habits.find((habit) => habit.id === action.habitId);
    // A deletion on another device wins over an old checkbox/edit; never resurrect it.
    if (!habit) return next;
    if (action.type === 'edit') {
      if (action.fields.hideWhenBehind && !habit.hideWhenBehind)
        habit.freezeCheckedThrough = addDays(today, -1);
      Object.assign(habit, action.fields);
    } else if (action.date >= habit.startDate || !action.done) {
      const dates = new Set(habit.completedDays);
      if (action.done) dates.add(action.date);
      else dates.delete(action.date);
      habit.completedDays = [...dates].sort();
    }
  }
  return habitsSnapshotSchema.parse(next);
}

/** Vacation dates are skipped: neither incrementing nor breaking any streak. */
export function habitStreak(
  habit: Habit,
  vacationDays: string[],
  today: string,
  behind = false,
) {
  const start = dayNumber(habit.startDate),
    end = dayNumber(today);
  const completed = new Set(habit.completedDays.map(dayNumber));
  const vacations = new Set(
    habitFrozenDays(habit, vacationDays, today, behind).map(dayNumber),
  );
  let current = 0,
    best = 0,
    total = 0;
  for (let day = start; day <= end; day++) {
    if (vacations.has(day)) continue;
    if (completed.has(day)) {
      current++;
      total++;
      best = Math.max(best, current);
    } else if (day < end) current = 0; // Today's unfinished habit still has until midnight.
  }
  return { current, best, total, frozen: vacations.has(end) };
}

export function habitFrozenDays(
  habit: Habit,
  vacationDays: string[],
  today: string,
  behind = false,
) {
  return [
    ...new Set([
      ...vacationDays,
      ...(habit.autoFrozenDays ?? []),
      ...(habit.hideWhenBehind && behind ? [today] : []),
    ]),
  ];
}

/** Finalize only completed days, using the learning states known at each day end. */
export function finalizeHabitFreezes(
  snapshot: HabitsSnapshot,
  entries: PaceHistoryEntry[],
  today: string,
): HabitsSnapshot {
  const yesterday = addDays(today, -1);
  const candidates = snapshot.habits.filter(
    (h) =>
      h.hideWhenBehind &&
      h.freezeCheckedThrough &&
      h.freezeCheckedThrough < yesterday,
  );
  if (!candidates.length) return snapshot;
  const firstDay = addDays(
    candidates.map((h) => h.freezeCheckedThrough!).sort()[0]!,
    1,
  );
  const ordered = [...entries].sort(
    (a, b) =>
      a.date.localeCompare(b.date) || a.capturedAt.localeCompare(b.capturedAt),
  );
  const baseline = ordered.filter((entry) => entry.date < firstDay).at(-1);
  const relevant = ordered.filter((entry) => entry.date >= firstDay);
  if (baseline) relevant.unshift({ ...baseline, date: firstDay });
  const behindDays = dailyPaceHistory(
    relevant,
    today,
    habitProgramBuffer(snapshot.program, snapshot.freeDays),
  )
    .filter((day) => day.days !== null && day.days < -1e-9)
    .map((day) => day.date);
  const ids = new Set(candidates.map((h) => h.id));
  return {
    ...snapshot,
    habits: snapshot.habits.map((h) =>
      !ids.has(h.id)
        ? h
        : {
            ...h,
            autoFrozenDays: [
              ...new Set([
                ...(h.autoFrozenDays ?? []),
                ...behindDays.filter(
                  (date) =>
                    date > h.freezeCheckedThrough! && date >= h.startDate,
                ),
              ]),
            ].sort(),
            freezeCheckedThrough: yesterday,
          },
    ),
  };
}
export function habitMonthDays(month: string): (string | null)[] {
  dateSchema.parse(month);
  const first = month.slice(0, 7) + '-01';
  const offset = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const days: (string | null)[] = Array.from({ length: offset }, () => null);
  for (
    let date = first;
    date.slice(0, 7) === first.slice(0, 7);
    date = addDays(date, 1)
  )
    days.push(date);
  while (days.length % 7) days.push(null);
  return days;
}
