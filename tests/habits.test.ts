import { describe, expect, it } from 'vitest';
import {
  applyHabitAction,
  emptyHabits,
  habitMonthDays,
  habitStreak,
  habitsSnapshotSchema,
  todayInBerlin,
  type Habit,
  capturePaceHistory,
  finalizeHabitFreezes,
} from '../packages/domain/src/index';
import {
  editHabitsReplica,
  receiveHabits,
  visibleHabits,
} from '../apps/web/src/habits-store';
import { fixtureCourse } from './helpers';
const habit = (completedDays: string[] = []): Habit => ({
  id: crypto.randomUUID(),
  name: 'Reading',
  color: 'amber',
  startDate: '2026-11-01',
  completedDays,
});
describe('daily habit streaks', () => {
  it('keeps an unfinished current day open, then resets at the next Berlin day', () => {
    const h = habit(['2026-11-01', '2026-11-02', '2026-11-03']);
    expect(habitStreak(h, [], '2026-11-04')).toMatchObject({
      current: 3,
      best: 3,
      total: 3,
    });
    expect(habitStreak(h, [], '2026-11-05')).toMatchObject({
      current: 0,
      best: 3,
    });
  });
  it('automatically bridges vacation days for every habit without incrementing the streak', () => {
    const vacations = ['2026-11-03', '2026-11-04', '2026-11-05'];
    const h = habit(['2026-11-01', '2026-11-02', '2026-11-06']);
    expect(habitStreak(h, vacations, '2026-11-05')).toMatchObject({
      current: 2,
      best: 2,
      frozen: true,
    });
    expect(habitStreak(h, vacations, '2026-11-06')).toMatchObject({
      current: 3,
      best: 3,
    });
    expect(
      habitStreak(
        { ...h, completedDays: ['2026-11-02', '2026-11-06'] },
        vacations,
        '2026-11-06',
      ).current,
    ).toBe(2);
    expect(habitStreak(h, [], '2026-11-06').current).toBe(1);
  });
  it('does not repair a missed day before vacation and preserves checkmarks while freezing', () => {
    const h = habit(['2026-11-01', '2026-11-03']);
    expect(habitStreak(h, ['2026-11-03'], '2026-11-03').current).toBe(0);
    const original = structuredClone(h);
    expect(
      habitStreak(h, ['2026-11-02', '2026-11-03'], '2026-11-04'),
    ).toMatchObject({ current: 1, total: 1 });
    expect(habitStreak(h, ['2026-11-02'], '2026-11-04')).toMatchObject({
      current: 2,
      total: 2,
    });
    expect(h).toEqual(original);
  });
  it('ignores future, duplicate and pre-start checkmarks', () => {
    const h = habit(['2026-10-31', '2026-11-01', '2026-11-01', '2026-11-30']);
    expect(habitStreak(h, [], '2026-11-02')).toMatchObject({
      current: 1,
      best: 1,
      total: 1,
    });
    expect(
      habitStreak({ ...h, startDate: '2026-12-01' }, [], '2026-11-22').current,
    ).toBe(0);
  });
  it('uses calendar dates rather than elapsed 24-hour windows across DST', () => {
    const h = {
      ...habit(['2026-10-24', '2026-10-26']),
      startDate: '2026-10-24',
    };
    expect(habitStreak(h, ['2026-10-25'], '2026-10-26').current).toBe(2);
    expect(todayInBerlin(new Date('2026-10-24T22:30:00Z'))).toBe('2026-10-25');
    const spring = {
      ...h,
      startDate: '2026-03-28',
      completedDays: ['2026-03-28', '2026-03-30'],
    };
    expect(habitStreak(spring, ['2026-03-29'], '2026-03-30').current).toBe(2);
  });
  it('builds a Monday-first month with leap-day support', () => {
    const days = habitMonthDays('2028-02-01');
    expect(days[0]).toBeNull();
    expect(days[1]).toBe('2028-02-01');
    expect(days).toContain('2028-02-29');
    expect(days.length % 7).toBe(0);
  });
});
describe('habit edits and vacation selection', () => {
  it('never lets late default-program initialization overwrite a user selection', () => {
    const replica = editHabitsReplica(
      { snapshot: emptyHabits(), pending: [] },
      { type: 'program', program: { option: 'days-each', customDays: 0 } },
      '2026-11-25',
      true,
    );
    const initialized = editHabitsReplica(
      replica,
      { type: 'program', program: { option: 'week-each', customDays: 7 } },
      '2026-11-25',
      true,
      [],
      true,
    );
    expect(initialized).toBe(replica);
    expect(visibleHabits(initialized, '2026-11-25').program).toEqual({
      option: 'days-each',
      customDays: 0,
    });
  });
  it('freezes only opted-in habits today and preserves completed days while hidden', () => {
    const h = habit(['2026-11-01', '2026-11-02']);
    expect(habitStreak(h, [], '2026-11-03', true).frozen).toBe(false);
    expect(
      habitStreak({ ...h, hideWhenBehind: true }, [], '2026-11-03', true),
    ).toMatchObject({ current: 2, frozen: true });
    expect(
      habitStreak({ ...h, hideWhenBehind: true }, [], '2026-11-03', false)
        .frozen,
    ).toBe(false);
  });
  it('reconstructs closed-app days from historical pace and keeps freezes after catching up or opting out', () => {
    const course = fixtureCourse({
      startDate: '2026-11-01',
      examDate: '2026-11-30',
      ects: 6,
      items: [],
      categories: [],
      materialPlan: { lectures: { total: 100, completed: 25, weight: 1 } },
    });
    const entries = [
      capturePaceHistory([course], [], new Date('2026-11-01T12:00:00Z')),
      capturePaceHistory(
        [
          {
            ...course,
            materialPlan: {
              lectures: { total: 100, completed: 80, weight: 1 },
            },
          },
        ],
        [],
        new Date('2026-11-08T12:00:00Z'),
      ),
    ];
    const h = {
      ...habit(['2026-11-04', '2026-11-05', '2026-11-08']),
      hideWhenBehind: true,
      freezeCheckedThrough: '2026-11-02',
    };
    const state = { ...emptyHabits(), habits: [h] };
    const finalized = finalizeHabitFreezes(state, entries, '2026-11-09');
    expect(finalized.habits[0]!.autoFrozenDays).toEqual([
      '2026-11-06',
      '2026-11-07',
    ]);
    expect(habitStreak(finalized.habits[0]!, [], '2026-11-09')).toMatchObject({
      current: 3,
      best: 3,
      frozen: false,
    });
    const off = applyHabitAction(
      finalized,
      { type: 'edit', habitId: h.id, fields: { hideWhenBehind: false } },
      '2026-11-09',
    );
    expect(habitStreak(off.habits[0]!, [], '2026-11-09').current).toBe(3);
    const relaxed = finalizeHabitFreezes(
      { ...state, program: { option: 'days-each', customDays: 0 } },
      entries,
      '2026-11-09',
    );
    expect(relaxed.habits[0]!.autoFrozenDays).toEqual([]);
    expect(state.habits[0]).not.toHaveProperty('autoFrozenDays');
  });
  it('starts automatic freezing when enabled and does not invent missing history or freeze unknown pace', () => {
    const h = habit();
    const enabled = applyHabitAction(
      { ...emptyHabits(), habits: [h] },
      { type: 'edit', habitId: h.id, fields: { hideWhenBehind: true } },
      '2026-11-10',
    );
    expect(enabled.habits[0]!.freezeCheckedThrough).toBe('2026-11-09');
    const unknown = finalizeHabitFreezes(enabled, [], '2026-11-13');
    expect(unknown.habits[0]!.autoFrozenDays).toEqual([]);
    expect(unknown.habits[0]!.freezeCheckedThrough).toBe('2026-11-12');
    expect(habitStreak(unknown.habits[0]!, [], '2026-11-13').current).toBe(0);
  });
  it('sets and removes inclusive date ranges without losing stored completions', () => {
    const h = habit(['2026-11-02']);
    const original = { ...emptyHabits(), habits: [h] };
    const next = applyHabitAction(
      original,
      {
        type: 'vacation',
        start: '2026-11-01',
        end: '2026-11-03',
        vacation: true,
      },
      '2026-11-22',
    );
    expect(next.vacationDays).toEqual([
      '2026-11-01',
      '2026-11-02',
      '2026-11-03',
    ]);
    expect(
      applyHabitAction(
        next,
        {
          type: 'vacation',
          start: '2026-11-02',
          end: '2026-11-02',
          vacation: false,
        },
        '2026-11-22',
      ).vacationDays,
    ).toEqual(['2026-11-01', '2026-11-03']);
    expect(next.habits[0]!.completedDays).toEqual(h.completedDays);
    expect(original.vacationDays).toEqual([]);
  });
  it('sets completions idempotently, rejects future days and does not recreate deleted habits', () => {
    const h = habit(),
      state = { ...emptyHabits(), habits: [h] };
    const action = {
      type: 'completion' as const,
      habitId: h.id,
      date: '2026-11-22',
      done: true,
    };
    const next = applyHabitAction(state, action, '2026-11-22');
    expect(applyHabitAction(next, action, '2026-11-22')).toEqual(next);
    expect(() =>
      applyHabitAction(next, { ...action, date: '2026-11-23' }, '2026-11-22'),
    ).toThrow();
    expect(
      applyHabitAction(emptyHabits(), action, '2026-11-22').habits,
    ).toEqual([]);
    expect(() =>
      applyHabitAction(
        next,
        {
          type: 'vacation',
          start: '2026-11-22',
          end: '2026-11-21',
          vacation: true,
        },
        '2026-11-22',
      ),
    ).toThrow();
  });
  it('validates user data and retains independent queued actions on cloud acknowledgment', () => {
    expect(
      habitsSnapshotSchema.safeParse({
        ...emptyHabits(),
        habits: [{ ...habit(), name: '' }],
      }).success,
    ).toBe(false);
    const h = habit();
    const first = editHabitsReplica(
      { snapshot: emptyHabits(), pending: [] },
      {
        type: 'create',
        habit: {
          id: h.id,
          name: h.name,
          color: h.color,
          startDate: h.startDate,
        },
      },
      '2026-11-22',
      true,
    );
    const id =
      first.pending[0]!.action.type === 'create'
        ? first.pending[0]!.action.habit.id
        : '';
    const edited = editHabitsReplica(
      first,
      { type: 'completion', habitId: id, date: '2026-11-22', done: true },
      '2026-11-22',
      true,
    );
    const server = { ...visibleHabits(first, '2026-11-22'), revision: 1 };
    const received = receiveHabits(edited, server, first.pending[0]!.requestId);
    expect(received.pending).toHaveLength(1);
    expect(
      visibleHabits(received, '2026-11-22').habits[0]!.completedDays,
    ).toEqual(['2026-11-22']);
    expect(
      receiveHabits(received, { ...emptyHabits(), revision: 0 }).snapshot,
    ).toEqual(server);
  });
});

describe('free days beside the exam program', () => {
  it('adds and removes ranges without freezing any habit, offline as well', () => {
    const today = '2026-11-10';
    let replica = editHabitsReplica(
      { snapshot: emptyHabits(), pending: [] },
      { type: 'free', start: '2026-12-24', end: '2026-12-26', free: true },
      today,
      true,
    );
    replica = editHabitsReplica(
      replica,
      { type: 'free', start: '2026-12-25', end: '2026-12-25', free: false },
      today,
      true,
    );
    expect(replica.pending).toHaveLength(2);
    const visible = visibleHabits(replica, today);
    expect(visible.freeDays).toEqual(['2026-12-24', '2026-12-26']);
    expect(visible.vacationDays).toEqual([]);
    expect(() =>
      applyHabitAction(
        emptyHabits(),
        { type: 'free', start: '2026-12-26', end: '2026-12-24', free: true },
        today,
      ),
    ).toThrow();
  });

  it('a free day does not put a course behind, so no habit is frozen for it', () => {
    const course = {
      ...fixtureCourse({
        startDate: '2026-11-01',
        examDate: '2026-11-18',
        ects: 5,
        items: [],
        categories: [],
      }),
      materialPlan: { lectures: { total: 100, completed: 25 } },
    };
    const entry = capturePaceHistory(
      [course],
      [],
      new Date('2026-11-02T18:00:00Z'),
    );
    const snapshot = {
      ...emptyHabits(),
      habits: [
        {
          ...habit(),
          hideWhenBehind: true,
          freezeCheckedThrough: '2026-11-01',
        },
      ],
    };
    // A quarter of 10 days is done: enough for the second day, not for the third.
    const frozen = (freeDays: string[]) =>
      finalizeHabitFreezes({ ...snapshot, freeDays }, [entry], '2026-11-04')
        .habits[0]!.autoFrozenDays;
    expect(frozen([])).toEqual(['2026-11-03']);
    expect(frozen(['2026-11-03'])).toEqual([]);
  });
});
