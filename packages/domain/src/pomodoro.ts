import { z } from 'zod';
import { addDays, todayInBerlin } from './dates';
import { calculateProgress } from './progress';
import {
  materialCompletion,
  reconcileMaterialEditorChange,
} from './material-summary';
import { MATERIAL_PROGRESS_KINDS } from './material-kinds';
import type { Workspace } from './model';
import type { StoredDocument } from './integration';
import type { ReplayedWorkDay } from './statistics';
import { studyEffortSampleSchema } from './study-effort';

/** The default lengths of a study block and a break. */
export const PHASE_MS = { study: 25 * 60_000, break: 5 * 60_000 };
/** The lengths a user can choose, in minutes. */
export const PHASE_MINUTES = {
  study: { min: 1, max: 180 },
  break: { min: 1, max: 60 },
} as const;
const MAX_PHASE_MS = PHASE_MINUTES.study.max * 60_000;
/** Longer without a sign of life: the device slept, so nobody was timed. */
export const ASLEEP_MS = 3 * 60_000;
/** Overtime is recorded in pieces, since one interval has a limited length. */
const OVERTIME_PIECE_MS = 60 * 60_000;
export type PhaseLengths = { studyMs: number; breakMs: number };
const phaseLength = (phase: 'study' | 'break') =>
  z
    .number()
    .int()
    .min(PHASE_MINUTES[phase].min * 60_000)
    .max(PHASE_MINUTES[phase].max * 60_000);
export const phaseLengthsSchema = z.strictObject({
  studyMs: phaseLength('study'),
  breakMs: phaseLength('break'),
});
const instant = z.number().int().nonnegative().max(4_102_444_800_000);
export const studyIntervalSchema = z
  .object({ id: z.string().uuid(), start: instant, end: instant })
  .refine(
    (v) => v.end >= v.start && v.end - v.start <= MAX_PHASE_MS,
    'Invalid study interval',
  );
export type StudyInterval = z.infer<typeof studyIntervalSchema>;
export const pomodoroStateSchema = z
  .object({
    phase: z.enum(['study', 'break']),
    status: z.enum(['paused', 'running', 'waiting']),
    phaseId: z.string().uuid(),
    remainingMs: z.number().int().min(0).max(MAX_PHASE_MS),
    startedAt: instant.nullable(),
    deadline: instant.nullable(),
    intervalId: z.string().uuid().nullable(),
    /** Chosen lengths; states saved before the choice use the defaults. */
    studyMs: phaseLength('study').optional(),
    breakMs: phaseLength('break').optional(),
    /**
     * Set once the phase is over: the overtime counted before `startedAt`.
     * The phase stays until the user ends it.
     */
    overtimeMs: z.number().int().min(0).optional(),
  })
  .refine(
    (s) =>
      (s.overtimeMs === undefined || s.remainingMs === 0) &&
      s.remainingMs <= phaseMs(s, s.phase) &&
      (s.status === 'running'
        ? s.startedAt !== null &&
          s.deadline !== null &&
          s.intervalId !== null &&
          s.deadline - s.startedAt === s.remainingMs
        : s.startedAt === null && s.deadline === null && s.intervalId === null),
    'Invalid timer state',
  );
export type PomodoroState = z.infer<typeof pomodoroStateSchema>;
export const pomodoroSnapshotSchema = z.object({
  revision: z.number().int().nonnegative(),
  state: pomodoroStateSchema.nullable(),
  ownerDevice: z.string().uuid().nullable(),
  leaseUntil: z.number().nullable(),
  trackingStartedAt: z.number(),
  productivityStartedAt: z.number().optional(),
  workUnit: z.literal('ects').optional(),
  intervals: z.array(studyIntervalSchema),
  effort: z.array(studyEffortSampleSchema).optional(),
  work: z.array(
    z.object({
      date: z.string(),
      weight: z.number().finite(),
      incomplete: z.boolean().optional(),
    }),
  ),
});
export type PomodoroSnapshot = z.infer<typeof pomodoroSnapshotSchema>;
export const pomodoroCommandSchema = z
  .object({
    requestId: z.string().uuid(),
    expectedRevision: z.number().int().nonnegative(),
    deviceId: z.string().uuid(),
    takeover: z.boolean().default(false),
    state: pomodoroStateSchema,
  })
  .strict();
export const pomodoroIntervalsSchema = z
  .object({
    intervals: z.array(studyIntervalSchema).max(100),
    effort: z.array(studyEffortSampleSchema).max(100).optional(),
  })
  .strict();
export type TimerCommand =
  | 'start'
  | 'pause'
  | 'stop'
  /** Ends this phase, early or in overtime, and starts the next one. */
  | 'next'
  | { remainingMs: number }
  | { lengths: PhaseLengths };

/** How long a phase lasts in this timer. */
export function phaseMs(
  state: { studyMs?: number; breakMs?: number },
  phase: 'study' | 'break',
): number {
  return phase === 'study'
    ? (state.studyMs ?? PHASE_MS.study)
    : (state.breakMs ?? PHASE_MS.break);
}
export function phaseLengths(state: PomodoroState): PhaseLengths {
  return { studyMs: phaseMs(state, 'study'), breakMs: phaseMs(state, 'break') };
}
export function freshPomodoro(
  phase: PomodoroState['phase'] = 'study',
  lengths?: PhaseLengths,
): PomodoroState {
  return {
    phase,
    phaseId: crypto.randomUUID(),
    status: 'paused',
    remainingMs: lengths ? phaseMs(lengths, phase) : PHASE_MS[phase],
    startedAt: null,
    deadline: null,
    intervalId: null,
    ...lengths,
  };
}
export function remainingTime(state: PomodoroState, now: number) {
  return state.status === 'running'
    ? Math.max(0, Math.min(state.remainingMs, state.deadline! - now))
    : state.remainingMs;
}
export const inOvertime = (state: PomodoroState) =>
  state.overtimeMs !== undefined;
/** How long the phase has been over. */
export function overtimeTime(state: PomodoroState, now: number) {
  if (state.overtimeMs === undefined) return 0;
  return (
    state.overtimeMs +
    (state.status === 'running' ? Math.max(0, now - state.startedAt!) : 0)
  );
}
function running(state: PomodoroState, now: number): PomodoroState {
  return {
    ...state,
    status: 'running',
    startedAt: now,
    deadline: now + state.remainingMs,
    intervalId: crypto.randomUUID(),
  };
}
function halted(
  state: PomodoroState,
  status: 'paused' | 'waiting',
  now: number,
): PomodoroState {
  return {
    ...state,
    status,
    remainingMs: remainingTime(state, now),
    ...(inOvertime(state) && { overtimeMs: overtimeTime(state, now) }),
    startedAt: null,
    deadline: null,
    intervalId: null,
  };
}
/**
 * The timer at `now`. A phase that is over goes on as overtime until the user
 * ends it. `lastSeen` is when the timer was last known to run: overtime while
 * the device slept is not counted, and the timer waits.
 */
export function samplePomodoro(
  state: PomodoroState,
  now: number,
  lastSeen = now,
) {
  if (state.status !== 'running')
    return { state, interval: null, completed: null as string | null };
  const asleep = now - lastSeen > ASLEEP_MS;
  const overtime = inOvertime(state);
  const end = Math.max(
    state.startedAt!,
    overtime ? (asleep ? lastSeen : now) : Math.min(now, state.deadline!),
  );
  const interval: StudyInterval | null =
    state.phase === 'study' && end > state.startedAt!
      ? { id: state.intervalId!, start: state.startedAt!, end }
      : null;
  if (overtime) {
    const counted = { ...state, overtimeMs: overtimeTime(state, end) };
    return {
      state: asleep
        ? halted(state, 'waiting', end)
        : end - state.startedAt! >= OVERTIME_PIECE_MS
          ? running(counted, end)
          : state,
      interval,
      completed: null,
    };
  }
  if (now < state.deadline!) return { state, interval, completed: null };
  const over = running(
    { ...state, remainingMs: 0, overtimeMs: 0 },
    state.deadline!,
  );
  return {
    state: asleep ? halted(over, 'waiting', state.deadline!) : over,
    interval,
    completed: state.phaseId,
  };
}
export function changePomodoro(
  before: PomodoroState,
  command: TimerCommand,
  now: number,
  lastSeen = now,
) {
  const sampled = samplePomodoro(before, now, lastSeen);
  let completed = sampled.completed;
  let state = sampled.state;
  const interval = sampled.interval;
  const lengths = phaseLengths(state);
  if (command === 'stop') state = freshPomodoro('study', lengths);
  else if (command === 'next')
    state = running(
      freshPomodoro(state.phase === 'study' ? 'break' : 'study', lengths),
      now,
    );
  else if (command === 'pause') state = halted(state, 'paused', now);
  else if (command === 'start') {
    if (state.status !== 'running')
      state = running(
        state.remainingMs || inOvertime(state)
          ? state
          : freshPomodoro(state.phase, lengths),
        now,
      );
  } else if ('lengths' in command) {
    const chosen = phaseLengthsSchema.parse(command.lengths);
    if (inOvertime(state)) state = { ...state, ...chosen };
    else {
      const wasRunning = state.status === 'running';
      const remaining = remainingTime(state, now);
      // An untouched phase starts over with its new length; one in progress
      // keeps its time, cut to the new length if that is shorter.
      const remainingMs =
        !wasRunning && remaining === phaseMs(state, state.phase)
          ? phaseMs(chosen, state.phase)
          : Math.min(remaining, phaseMs(chosen, state.phase));
      state = {
        ...halted(
          state,
          state.status === 'waiting' ? 'waiting' : 'paused',
          now,
        ),
        ...chosen,
        remainingMs,
      };
      if (wasRunning) state = running(state, now);
    }
  } else {
    const ms = command.remainingMs;
    if (!Number.isInteger(ms) || ms < 0 || ms > phaseMs(state, state.phase))
      throw new Error('Invalid remaining time');
    const wasRunning = state.status === 'running';
    if (ms === 0) {
      if (!inOvertime(state)) {
        completed ??= state.phaseId;
        state = {
          ...halted(state, wasRunning ? 'paused' : 'waiting', now),
          remainingMs: 0,
          overtimeMs: 0,
        };
        if (wasRunning) state = running(state, now);
      }
    } else {
      const { overtimeMs, ...rest } = halted(state, 'paused', now);
      state = {
        ...rest,
        remainingMs: ms,
        // More time after the end is a new phase end to announce.
        ...(overtimeMs !== undefined && { phaseId: crypto.randomUUID() }),
      };
      if (wasRunning) state = running(state, now);
    }
  }
  return { state, interval, completed };
}

/** Merge checkpoints by ID, then union actual time (never countdown positions). */
export function mergeStudyIntervals(
  ...groups: StudyInterval[][]
): StudyInterval[] {
  const records = new Map<string, StudyInterval>();
  for (const interval of groups.flat()) {
    const old = records.get(interval.id);
    if (!old || (old.start === interval.start && interval.end > old.end))
      records.set(interval.id, interval);
  }
  return [...records.values()].sort((a, b) => a.start - b.start);
}
export function unionStudyIntervals(intervals: StudyInterval[]) {
  const union: { start: number; end: number }[] = [];
  for (const row of mergeStudyIntervals(intervals)) {
    const last = union.at(-1);
    if (last && row.start <= last.end) last.end = Math.max(last.end, row.end);
    else union.push({ start: row.start, end: row.end });
  }
  return union;
}
export function studyTimeByDay(intervals: StudyInterval[]) {
  const days = new Map<string, number>();
  for (const row of unionStudyIntervals(intervals)) {
    let start = row.start;
    while (start < row.end) {
      const date = todayInBerlin(new Date(start));
      if (todayInBerlin(new Date(row.end - 1)) === date) {
        days.set(date, (days.get(date) ?? 0) + row.end - start);
        break;
      }
      // Binary search the next calendar boundary; avoids assuming 24-hour DST days.
      let lo = start + 1,
        hi = start + 27 * 3_600_000;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (todayInBerlin(new Date(mid)) === date) lo = mid + 1;
        else hi = mid;
      }
      const end = Math.min(row.end, lo);
      days.set(date, (days.get(date) ?? 0) + end - start);
      start = end;
    }
  }
  return [...days].map(([date, milliseconds]) => ({
    date,
    seconds: milliseconds / 1000,
  }));
}

/** Completion-only counterfactual: metadata edits establish a baseline, not output. */
export function completedWorkDelta(
  before: Workspace,
  after: Workspace,
  documents?: StoredDocument[],
) {
  return completedWorkMeasurement(before, after, documents).weight;
}

export function completedWorkMeasurement(
  before: Workspace,
  after: Workspace,
  documents?: StoredDocument[],
) {
  let delta = 0;
  let incomplete = false;
  for (const course of after.courses) {
    const old = before.courses.find((c) => c.id === course.id);
    if (!old) continue;
    const oldItems = new Map(old.items.map((item) => [item.id, item]));
    // First apply metadata/classification edits with the original completion.
    const metadata = reconcileMaterialEditorChange(
      old,
      {
        ...course,
        materialPlan: structuredClone(old.materialPlan),
        items: course.items.map((item) => ({
          ...item,
          completion: oldItems.get(item.id)?.completion ?? item.completion,
        })),
      },
      documents,
    );
    const baseline = structuredClone(course);
    baseline.items = metadata.items;
    const counts = materialCompletion(metadata, documents);
    for (const kind of MATERIAL_PROGRESS_KINDS) {
      if (baseline.materialPlan?.[kind]?.completed !== undefined)
        baseline.materialPlan[kind]!.completed = counts.completed[kind];
    }
    // Existing overrides in metadata remain authoritative during weight-only edits.
    const progress = calculateProgress(course, course.startDate, documents);
    const difference =
      progress.completedWeight -
      calculateProgress(baseline, baseline.startDate, documents)
        .completedWeight;
    if (Math.abs(difference) < 1e-9) continue;
    if (course.ects == null) {
      incomplete = true;
      continue;
    }
    // Internal material weights distribute a fixed course-sized ECTS budget.
    if (course.ects > 0 && progress.totalWeight > 0)
      delta += (course.ects * difference) / progress.totalWeight;
  }
  return { weight: Math.abs(delta) < 1e-9 ? 0 : delta, incomplete };
}

export interface ProductivityDay {
  date: string;
  studySeconds: number | null;
  weight: number | null;
  ratio: number | null;
  complete: boolean;
  reason?:
    | 'legacy'
    | 'partial'
    | 'missing-ects'
    | 'baseline'
    | 'missing-inputs'
    | 'study-untracked';
  recalculated?: boolean;
}
export function productivityDays(
  snapshot: Pick<
    PomodoroSnapshot,
    | 'trackingStartedAt'
    | 'intervals'
    | 'work'
    | 'productivityStartedAt'
    | 'workUnit'
  >,
  today: string,
  replayed: ReplayedWorkDay[] = [],
): ProductivityDay[] {
  const first = todayInBerlin(new Date(snapshot.trackingStartedAt));
  const normalizedFrom =
    snapshot.workUnit === 'ects' && snapshot.productivityStartedAt !== undefined
      ? todayInBerlin(new Date(snapshot.productivityStartedAt))
      : null;
  const seconds = new Map(
    studyTimeByDay(snapshot.intervals).map((day) => [day.date, day.seconds]),
  );
  const work = new Map(snapshot.work.map((row) => [row.date, row]));
  const replay = new Map(replayed.map((day) => [day.date, day]));
  const earliest = [first, ...replayed.map((day) => day.date)].sort()[0]!;
  const days: ProductivityDay[] = [];
  for (let date = earliest; date < today; date = addDays(date, 1)) {
    const time = date < first ? null : (seconds.get(date) ?? 0);
    const rebuilt = replay.get(date);
    const reason = rebuilt
      ? (rebuilt.reason ??
        (date < first
          ? 'study-untracked'
          : date === first
            ? 'partial'
            : undefined))
      : !normalizedFrom || date < normalizedFrom
        ? 'legacy'
        : work.get(date)?.incomplete
          ? 'missing-ects'
          : date === first || date === normalizedFrom
            ? 'partial'
            : undefined;
    const weight = rebuilt
      ? rebuilt.weight
      : reason === 'legacy' || reason === 'missing-ects'
        ? null
        : (work.get(date)?.weight ?? 0);
    const complete = !reason && time !== null && weight !== null;
    days.push({
      date,
      studySeconds: time,
      weight,
      complete,
      reason,
      recalculated: !!rebuilt,
      ratio:
        complete && time !== null && time > 0 && weight !== null
          ? weight / (time / 3600)
          : null,
    });
  }
  return days;
}
export function productivitySummary(days: ProductivityDay[]) {
  const pairs = days.filter(
    (d) => d.complete && d.studySeconds !== null && d.weight !== null,
  );
  const n = pairs.length;
  const hours = pairs.reduce((sum, d) => sum + d.studySeconds! / 3600, 0);
  const weight = pairs.reduce((sum, d) => sum + d.weight!, 0);
  const meanX = n ? hours / n : 0,
    meanY = n ? weight / n : 0;
  let xx = 0,
    yy = 0,
    xy = 0;
  for (const d of pairs) {
    const x = d.studySeconds! / 3600 - meanX,
      y = d.weight! - meanY;
    xx += x * x;
    yy += y * y;
    xy += x * y;
  }
  return {
    n,
    hours,
    weight,
    ratio: hours > 0 ? weight / hours : null,
    correlation:
      n >= 3 && xx > 0 && yy > 0
        ? Math.max(-1, Math.min(1, xy / Math.sqrt(xx * yy)))
        : null,
  };
}
