import { z } from 'zod';
import { dateSchema } from './model';
import { addDays, dayNumber } from './dates';

export const muscleGroups = [
  'legs',
  'glutes',
  'core',
  'back',
  'chest',
  'shoulders',
  'arms',
] as const;
export const muscleGroupSchema = z.enum(muscleGroups);
export type MuscleGroup = z.infer<typeof muscleGroupSchema>;
const minutes = z.number().finite().nonnegative().max(1_000_000);
const target = minutes.positive();
export const fitnessTimeZoneSchema = z
  .string()
  .max(100)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value }).format();
      return true;
    } catch {
      return false;
    }
  }, 'Invalid calendar timezone');
const groupTargetSchema = z
  .object({ enabled: z.boolean(), sessionMinutes: target })
  .strict();
const groupTargetsSchema = z.object(
  Object.fromEntries(muscleGroups.map((g) => [g, groupTargetSchema])) as Record<
    MuscleGroup,
    typeof groupTargetSchema
  >,
);
export const fitnessTargetsSchema = z
  .object({ aerobicWeekly: target, muscles: groupTargetsSchema })
  .strict();
export type FitnessTargets = z.infer<typeof fitnessTargetsSchema>;
const unitsSchema = z.object({
  aerobic: z.number().finite(),
  muscles: z.object(
    Object.fromEntries(
      muscleGroups.map((g) => [g, z.number().finite()]),
    ) as Record<MuscleGroup, z.ZodNumber>,
  ),
});
export type FitnessUnits = z.infer<typeof unitsSchema>;
const sessionSchema = z.object({ id: z.string().uuid(), minutes: target });
export const fitnessStateSchema = z.object({
  startedOn: dateSchema,
  timeZone: fitnessTimeZoneSchema,
  targets: fitnessTargetsSchema,
  sound: z.boolean(),
  configId: z.string(),
  configs: z.array(
    z.object({
      id: z.string(),
      changedOn: dateSchema,
      effectiveFrom: dateSchema,
      targets: fitnessTargetsSchema,
    }),
  ),
  balanceUnits: unitsSchema,
  days: z.array(
    z.object({
      date: dateSchema,
      requirements: unitsSchema,
      openingUnits: unitsSchema,
      openingDays: z.number().finite(),
      originalOpening: z
        .object({ units: unitsSchema, days: z.number().finite() })
        .optional(),
    }),
  ),
  activities: z.array(
    z.object({
      date: dateSchema,
      aerobicMinutes: minutes,
      muscles: z.partialRecord(muscleGroupSchema, sessionSchema),
    }),
  ),
  adjustments: z.array(
    z.object({
      id: z.string().uuid(),
      postedOn: dateSchema,
      activityDate: dateSchema,
      category: z.enum(['aerobic', ...muscleGroups]),
      deltaUnits: z.number().finite(),
    }),
  ),
  requirementCorrections: z
    .array(
      z.object({
        id: z.string().uuid(),
        date: dateSchema,
        postedOn: dateSchema,
        before: unitsSchema,
        after: unitsSchema,
      }),
    )
    .optional(),
});
export type FitnessState = z.infer<typeof fitnessStateSchema>;
const musclePatch = z.partialRecord(
  muscleGroupSchema,
  groupTargetSchema.partial().strict(),
);
export const fitnessActionSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('aerobic'),
      date: dateSchema,
      minutes,
      previous: minutes,
    })
    .strict(),
  z
    .object({
      type: z.literal('muscle'),
      date: dateSchema,
      group: muscleGroupSchema,
      done: z.boolean(),
      configId: z.string().max(100),
      sessionId: z.string().uuid().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('settings'),
      recalculateDate: dateSchema.optional(),
      fields: z
        .object({
          aerobicWeekly: target.optional(),
          muscles: musclePatch.optional(),
          sound: z.boolean().optional(),
        })
        .strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal('requirements'),
      date: dateSchema,
      configId: z.string().max(100),
      previous: unitsSchema,
    })
    .strict(),
]);
export type FitnessAction = z.infer<typeof fitnessActionSchema>;
export const fitnessRequestSchema = z
  .object({ requestId: z.string().uuid(), action: fitnessActionSchema })
  .strict();
export type FitnessRequest = z.infer<typeof fitnessRequestSchema>;
export const fitnessSnapshotSchema = z.object({
  revision: z.number().int().nonnegative(),
  state: fitnessStateSchema.nullable(),
});
export type FitnessSnapshot = z.infer<typeof fitnessSnapshotSchema>;
export const fitnessOutcomeSchema = z.object({
  deltaMinutes: z.number(),
  celebrate: z.boolean(),
  deltaDays: z.number(),
  fromDays: z.number(),
  toDays: z.number(),
});
export type FitnessOutcome = z.infer<typeof fitnessOutcomeSchema>;
export const fitnessResponseSchema = fitnessSnapshotSchema.extend({
  outcome: fitnessOutcomeSchema.optional(),
});
export class FitnessConflict extends Error {}
export function fitnessDate(
  timeZone: string,
  now: number | Date = Date.now(),
): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(now));
  return ['year', 'month', 'day']
    .map((type) => parts.find((p) => p.type === type)!.value)
    .join('-');
}
export const zeroFitnessUnits = (): FitnessUnits => ({
  aerobic: 0,
  muscles: Object.fromEntries(muscleGroups.map((g) => [g, 0])) as Record<
    MuscleGroup,
    number
  >,
});
export const totalFitnessUnits = (u: FitnessUnits) =>
  u.aerobic + muscleGroups.reduce((sum, g) => sum + u.muscles[g], 0);
export const fitnessRequirements = (t: FitnessTargets): FitnessUnits => ({
  aerobic: t.aerobicWeekly,
  muscles: Object.fromEntries(
    muscleGroups.map((g) => [
      g,
      t.muscles[g].enabled ? 2 * t.muscles[g].sessionMinutes : 0,
    ]),
  ) as Record<MuscleGroup, number>,
});
export const defaultFitnessTargets = (): FitnessTargets => ({
  aerobicWeekly: 150,
  muscles: Object.fromEntries(
    muscleGroups.map((g) => [g, { enabled: true, sessionMinutes: 15 }]),
  ) as FitnessTargets['muscles'],
});
export function startFitness(
  date: string,
  timeZone: string,
  targets = defaultFitnessTargets(),
): FitnessState {
  dateSchema.parse(date);
  fitnessTimeZoneSchema.parse(timeZone);
  fitnessTargetsSchema.parse(targets);
  return {
    startedOn: date,
    timeZone,
    targets: structuredClone(targets),
    sound: true,
    configId: 'initial',
    configs: [
      {
        id: 'initial',
        changedOn: date,
        effectiveFrom: date,
        targets: structuredClone(targets),
      },
    ],
    balanceUnits: zeroFitnessUnits(),
    days: [
      {
        date,
        requirements: fitnessRequirements(targets),
        openingUnits: zeroFitnessUnits(),
        openingDays: 0,
      },
    ],
    activities: [],
    adjustments: [],
  };
}
/** Units are one seventh of a minute: charge the weekly numerator once per completed day. No intermediate rounding. */
export function advanceFitness(
  state: FitnessState,
  today: string,
): FitnessState {
  dateSchema.parse(today);
  let last = state.days.at(-1)!;
  if (today <= last.date) return state;
  if (dayNumber(today) - dayNumber(last.date) > 100_000)
    throw new Error('Fitness history exceeds the supported calendar range');
  const next = structuredClone(state);
  while (last.date < today) {
    next.balanceUnits.aerobic -= last.requirements.aerobic;
    for (const g of muscleGroups)
      next.balanceUnits.muscles[g] -= last.requirements.muscles[g];
    const date = addDays(last.date, 1);
    const config = next.configs.filter((c) => c.effectiveFrom <= date).at(-1)!;
    const requirements = fitnessRequirements(config.targets);
    const day = {
      date,
      requirements,
      openingUnits: structuredClone(next.balanceUnits),
      openingDays:
        totalFitnessUnits(next.balanceUnits) / totalFitnessUnits(requirements),
    };
    next.days.push(day);
    last = day;
  }
  return next;
}
export function fitnessProgress(state: FitnessState) {
  const weekly = totalFitnessUnits(fitnessRequirements(state.targets));
  return {
    overallDays: totalFitnessUnits(state.balanceUnits) / weekly,
    overallMinutes: totalFitnessUnits(state.balanceUnits) / 7,
    weekly,
    daily: weekly / 7,
    aerobicDays: state.balanceUnits.aerobic / state.targets.aerobicWeekly,
    muscles: Object.fromEntries(
      muscleGroups.map((g) => [
        g,
        state.balanceUnits.muscles[g] /
          (2 * state.targets.muscles[g].sessionMinutes),
      ]),
    ) as Record<MuscleGroup, number>,
  };
}
export function fitnessTrainingDays(
  state: FitnessState,
  group: MuscleGroup,
  today: string,
) {
  return state.activities
    .filter(
      (a) =>
        a.date >= addDays(today, -6) && a.date <= today && a.muscles[group],
    )
    .map((a) => a.date)
    .sort();
}
export const fitnessDayCredits = (state: FitnessState, date: string) => {
  const a = state.activities.find((a) => a.date === date);
  return a
    ? a.aerobicMinutes +
        muscleGroups.reduce((sum, g) => sum + (a.muscles[g]?.minutes ?? 0), 0)
    : 0;
};
export function fitnessAccounting(state: FitnessState) {
  return {
    creditedMinutes: state.activities.reduce(
      (sum, a) =>
        sum +
        a.aerobicMinutes +
        muscleGroups.reduce(
          (credit, g) => credit + (a.muscles[g]?.minutes ?? 0),
          0,
        ),
      0,
    ),
    requiredMinutes:
      state.days
        .slice(0, -1)
        .reduce((sum, d) => sum + totalFitnessUnits(d.requirements), 0) / 7,
    completedDays: state.days.length - 1,
  };
}
const sameUnits = (a: FitnessUnits, b: FitnessUnits) =>
  a.aerobic === b.aerobic &&
  muscleGroups.every((g) => a.muscles[g] === b.muscles[g]);
/** An explicitly chosen correction. Ordinary target edits never rewrite completed days. */
function replaceRequirements(
  state: FitnessState,
  date: string,
  requirements: FitnessUnits,
  today: string,
  id: string,
) {
  const index = state.days.findIndex((d) => d.date === date);
  if (index < 0)
    throw new Error('Activity date is outside the tracking calendar');
  const day = state.days[index]!,
    before = structuredClone(day.requirements);
  if (sameUnits(before, requirements)) return;
  const delta = zeroFitnessUnits();
  delta.aerobic = before.aerobic - requirements.aerobic;
  for (const g of muscleGroups)
    delta.muscles[g] = before.muscles[g] - requirements.muscles[g];
  const adjust = (units: FitnessUnits) => {
    units.aerobic += delta.aerobic;
    for (const g of muscleGroups) units.muscles[g] += delta.muscles[g];
  };
  day.requirements = structuredClone(requirements);
  if (date < today) adjust(state.balanceUnits);
  for (let i = index; i < state.days.length; i++) {
    const d = state.days[i]!;
    d.originalOpening ??= {
      units: structuredClone(d.openingUnits),
      days: d.openingDays,
    };
    if (i > index) adjust(d.openingUnits);
    d.openingDays =
      totalFitnessUnits(d.openingUnits) / totalFitnessUnits(d.requirements);
  }
  (state.requirementCorrections ??= []).push({
    id,
    date,
    postedOn: today,
    before,
    after: structuredClone(requirements),
  });
}
export function applyFitnessRequest(
  source: FitnessState,
  request: FitnessRequest,
  today: string,
): { state: FitnessState; outcome: FitnessOutcome } {
  fitnessRequestSchema.parse(request);
  let state = advanceFitness(source, today);
  const fromDays = fitnessProgress(state).overallDays;
  const empty = (): FitnessOutcome => ({
    deltaMinutes: 0,
    celebrate: false,
    deltaDays: 0,
    fromDays,
    toDays: fromDays,
  });
  const { action, requestId } = request;
  if (
    state.adjustments.some((a) => a.id === requestId) ||
    state.configs.some((c) => c.id === requestId) ||
    state.requirementCorrections?.some((c) => c.id === requestId)
  )
    return { state, outcome: empty() };
  state = structuredClone(state);
  if (action.type === 'settings') {
    if (action.recalculateDate && action.recalculateDate !== today)
      throw new FitnessConflict(
        'The selected day has ended or differs from the tracking calendar. Review the targets and choose today or tomorrow again.',
      );
    const { fields } = action;
    if (fields.aerobicWeekly !== undefined)
      state.targets.aerobicWeekly = fields.aerobicWeekly;
    if (fields.muscles)
      for (const g of muscleGroups)
        if (fields.muscles[g])
          Object.assign(state.targets.muscles[g], fields.muscles[g]);
    if (fields.sound !== undefined) state.sound = fields.sound;
    if (
      JSON.stringify(state.targets) !== JSON.stringify(source.targets) ||
      action.recalculateDate
    ) {
      state.configId = requestId;
      state.configs.push({
        id: requestId,
        changedOn: today,
        effectiveFrom: action.recalculateDate ?? addDays(today, 1),
        targets: structuredClone(state.targets),
      });
      if (action.recalculateDate)
        replaceRequirements(
          state,
          today,
          fitnessRequirements(state.targets),
          today,
          requestId,
        );
    }
    return { state, outcome: empty() };
  }
  if (action.date < state.startedOn || action.date > today)
    throw new Error('Activity date is outside the tracking calendar');
  if (action.type === 'requirements') {
    const config = state.configs.find((c) => c.id === action.configId);
    if (!config)
      throw new Error('The recorded target configuration is unavailable');
    const day = state.days.find((d) => d.date === action.date)!;
    const requirements = fitnessRequirements(config.targets);
    if (
      !sameUnits(day.requirements, action.previous) &&
      !sameUnits(day.requirements, requirements)
    )
      throw new FitnessConflict(
        'This day’s requirement changed on another device. Review it before recalculating.',
      );
    replaceRequirements(state, action.date, requirements, today, requestId);
    return {
      state,
      outcome: { ...empty(), toDays: fitnessProgress(state).overallDays },
    };
  }
  let activity = state.activities.find((a) => a.date === action.date);
  if (!activity) {
    activity = { date: action.date, aerobicMinutes: 0, muscles: {} };
    state.activities.push(activity);
    state.activities.sort((a, b) => a.date.localeCompare(b.date));
  }
  let delta = 0,
    celebrate = false;
  if (action.type === 'aerobic') {
    if (
      activity.aerobicMinutes !== action.previous &&
      activity.aerobicMinutes !== action.minutes
    )
      throw new FitnessConflict(
        'Aerobic minutes changed on another device. Review the current value.',
      );
    delta = action.minutes - activity.aerobicMinutes;
    activity.aerobicMinutes = action.minutes;
    state.balanceUnits.aerobic += delta * 7;
    celebrate = delta > 0;
  } else {
    const old = activity.muscles[action.group];
    if (action.done && !old) {
      const config = state.configs.find((c) => c.id === action.configId);
      if (!config || !config.targets.muscles[action.group].enabled)
        throw new Error(
          'The recorded muscle target configuration is unavailable',
        );
      const previousFrequency = fitnessTrainingDays(
        state,
        action.group,
        action.date,
      ).length;
      delta = config.targets.muscles[action.group].sessionMinutes;
      activity.muscles[action.group] = { id: requestId, minutes: delta };
      celebrate = previousFrequency < 2;
    } else if (!action.done && old) {
      if (action.sessionId !== old.id)
        throw new FitnessConflict(
          'This session changed on another device. Review it before removing.',
        );
      delta = -old.minutes;
      delete activity.muscles[action.group];
    }
    state.balanceUnits.muscles[action.group] += delta * 7;
  }
  if (delta !== 0)
    state.adjustments.push({
      id: requestId,
      postedOn: today,
      activityDate: action.date,
      category: action.type === 'aerobic' ? 'aerobic' : action.group,
      deltaUnits: delta * 7,
    });
  const toDays = fitnessProgress(state).overallDays;
  return {
    state,
    outcome: {
      deltaMinutes: delta,
      celebrate,
      deltaDays: delta / fitnessProgress(state).daily,
      fromDays,
      toDays,
    },
  };
}
/** Independent reconstruction from current activity credits and frozen completed-day requirements. */
export function verifyFitnessBalances(state: FitnessState): boolean {
  const expected = zeroFitnessUnits();
  for (const activity of state.activities) {
    expected.aerobic += activity.aerobicMinutes * 7;
    for (const g of muscleGroups)
      expected.muscles[g] += (activity.muscles[g]?.minutes ?? 0) * 7;
  }
  for (const day of state.days.slice(0, -1)) {
    expected.aerobic -= day.requirements.aerobic;
    for (const g of muscleGroups)
      expected.muscles[g] -= day.requirements.muscles[g];
  }
  const same = (a: number, b: number) =>
    Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  return (
    same(expected.aerobic, state.balanceUnits.aerobic) &&
    muscleGroups.every((g) =>
      same(expected.muscles[g], state.balanceUnits.muscles[g]),
    )
  );
}
