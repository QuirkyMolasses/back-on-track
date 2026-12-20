import { describe, it, expect } from 'vitest';
import {
  startFitness,
  advanceFitness,
  applyFitnessRequest,
  fitnessProgress,
  fitnessTrainingDays,
  fitnessDayCredits,
  verifyFitnessBalances,
  defaultFitnessTargets,
  fitnessDate,
  fitnessRequestSchema,
  fitnessAccounting,
  muscleGroups,
  addDays,
  type FitnessState,
  type FitnessAction,
} from '../packages/domain/src/index';
const start = '2026-03-25';
const fresh = () => startFitness(start, 'Europe/Berlin');
const edit = (
  s: FitnessState,
  action: FitnessAction,
  today = s.days.at(-1)!.date,
  id = crypto.randomUUID(),
) => applyFitnessRequest(s, { requestId: id, action }, today);
const settings = (
  s: FitnessState,
  fields: Extract<FitnessAction, { type: 'settings' }>['fields'],
  date?: string,
) => edit(s, { type: 'settings', fields }, date).state;
const muscle = (
  s: FitnessState,
  group = 'legs' as (typeof muscleGroups)[number],
  date = s.days.at(-1)!.date,
) =>
  edit(
    s,
    { type: 'muscle', date, group, done: true, configId: s.configId },
    date,
  );

describe('Fitness cumulative accounting', () => {
  const corePlan = (aerobicWeekly = 120) => ({
    aerobicWeekly,
    muscles: Object.fromEntries(
      muscleGroups.map((g) => [g, { enabled: g === 'core' }]),
    ),
  });
  it('matches total credit / daily target minus completed days for a constant 20-minute plan', () => {
    let s = edit(fresh(), {
      type: 'settings',
      recalculateDate: start,
      fields: corePlan(110),
    }).state;
    s = edit(s, {
      type: 'aerobic',
      date: start,
      minutes: 29,
      previous: 0,
    }).state;
    s = muscle(advanceFitness(s, addDays(start, 1)), 'core').state;
    expect(fitnessProgress(s).daily).toBe(20);
    expect(fitnessProgress(s).overallDays).toBeCloseTo(44 / 20 - 1);
    s = advanceFitness(s, addDays(start, 2));
    expect(fitnessProgress(s).overallDays).toBeCloseTo(0.2);
    expect(fitnessAccounting(s)).toEqual({
      creditedMinutes: 44,
      requiredMinutes: 40,
      completedDays: 2,
    });
    expect(verifyFitnessBalances(s)).toBe(true);
  });
  it('reproduces the screenshot and explicitly fixes its first-day default requirement without changing exercise', () => {
    let s = settings(fresh(), corePlan());
    s = edit(s, {
      type: 'aerobic',
      date: start,
      minutes: 29,
      previous: 0,
    }).state;
    s = muscle(advanceFitness(s, addDays(start, 1)), 'core').state;
    expect(fitnessProgress(s).overallDays).toBeCloseTo(-0.3466666667);
    const before = structuredClone(s);
    const correction = {
      type: 'requirements' as const,
      date: start,
      configId: s.configId,
      previous: s.days[0]!.requirements,
    };
    const id = crypto.randomUUID();
    const fixed = edit(s, correction, addDays(start, 1), id);
    s = fixed.state;
    expect(fitnessProgress(s).overallDays).toBeCloseTo(
      (44 - 150 / 7) / (150 / 7),
    );
    expect(s.activities).toEqual(before.activities);
    expect(s.adjustments).toEqual(before.adjustments);
    expect(s.configs).toEqual(before.configs);
    expect(s.days[1]!.originalOpening!.days).toBe(before.days[1]!.openingDays);
    expect(s.days[1]!.openingDays).toBeCloseTo((29 - 150 / 7) / (150 / 7));
    expect(s.requirementCorrections).toHaveLength(1);
    expect(fixed.outcome).toMatchObject({ celebrate: false, deltaMinutes: 0 });
    expect(edit(s, correction, addDays(start, 1), id).state).toEqual(s);
    expect(edit(s, correction).state).toEqual(s);
    expect(verifyFitnessBalances(s)).toBe(true);
  });
  it('recalculates today only when explicitly selected and preserves exact balances and earlier days', () => {
    const original = advanceFitness(fresh(), addDays(start, 3));
    const today = addDays(start, 3);
    const adjusted = edit(original, {
      type: 'settings',
      fields: corePlan(),
      recalculateDate: today,
    }).state;
    const tomorrow = settings(original, corePlan());
    expect(adjusted.balanceUnits).toEqual(original.balanceUnits);
    expect(adjusted.days.slice(0, -1)).toEqual(original.days.slice(0, -1));
    expect(adjusted.days.at(-1)!.requirements.aerobic).toBe(120);
    expect(adjusted.days.at(-1)!.requirements.muscles.arms).toBe(0);
    expect(tomorrow.days).toEqual(original.days);
    expect(
      advanceFitness(adjusted, addDays(today, 1)).balanceUnits.aerobic,
    ).toBe(original.balanceUnits.aerobic - 120);
    expect(
      advanceFitness(tomorrow, addDays(today, 1)).balanceUnits.aerobic,
    ).toBe(original.balanceUnits.aerobic - 150);
    expect(verifyFitnessBalances(adjusted)).toBe(true);
  });
  it('keeps correction accounting valid across multiple missed days, DST, repeated correction and original-credit removal', () => {
    let s = muscle(fresh(), 'core').state;
    const session = s.activities[0]!.muscles.core!;
    s = settings(s, corePlan());
    s = advanceFitness(s, addDays(start, 10));
    const before = structuredClone(s.days);
    s = edit(s, {
      type: 'requirements',
      date: addDays(start, 2),
      configId: s.configId,
      previous: s.days[2]!.requirements,
    }).state;
    // A day already on this plan is a no-op.
    expect(s.days).toEqual(before);
    s = edit(s, {
      type: 'requirements',
      date: start,
      configId: s.configId,
      previous: s.days[0]!.requirements,
    }).state;
    expect(s.days.at(-1)!.openingDays).toBeCloseTo(
      (15 - (10 * 150) / 7) / (150 / 7),
    );
    s = edit(s, {
      type: 'muscle',
      date: start,
      group: 'core',
      done: false,
      configId: s.configId,
      sessionId: session.id,
    }).state;
    expect(verifyFitnessBalances(s)).toBe(true);
    expect(fitnessProgress(s).overallDays).toBeCloseTo(-10);
  });
  it('rejects a stale correction, invalid correction date and a today choice that crossed midnight', () => {
    let s = advanceFitness(fresh(), addDays(start, 1));
    s = settings(s, corePlan());
    expect(() =>
      edit(s, {
        type: 'requirements',
        date: start,
        configId: s.configId,
        previous: { ...s.days[0]!.requirements, aerobic: 999 },
      }),
    ).toThrow(/another device/);
    expect(() =>
      edit(s, {
        type: 'requirements',
        date: addDays(start, 2),
        configId: s.configId,
        previous: s.days[0]!.requirements,
      }),
    ).toThrow(/calendar/);
    expect(() =>
      edit(s, { type: 'settings', fields: corePlan(), recalculateDate: start }),
    ).toThrow(/selected day has ended/);
    expect(() =>
      edit(s, {
        type: 'requirements',
        date: start,
        configId: 'unknown',
        previous: s.days[0]!.requirements,
      }),
    ).toThrow(/configuration is unavailable/);
  });
  it('starts at zero with 150 aerobic and seven 2×15 minute group targets', () => {
    const s = fresh();
    expect(fitnessProgress(s)).toMatchObject({
      overallDays: 0,
      overallMinutes: 0,
      aerobicDays: 0,
      weekly: 360,
      daily: 360 / 7,
    });
    expect(s.days[0]!.openingDays).toBe(0);
    expect(verifyFitnessBalances(s)).toBe(true);
  });
  it.each([0, 0.5, 20, 150, 600])(
    'sets aerobic minutes to %s without duplicate credits and reverses corrections',
    (minutes) => {
      let s = fresh();
      s = edit(s, { type: 'aerobic', date: start, minutes, previous: 0 }).state;
      expect(fitnessProgress(s).overallMinutes).toBeCloseTo(minutes);
      expect(fitnessProgress(s).aerobicDays).toBeCloseTo((minutes * 7) / 150);
      const same = edit(s, {
        type: 'aerobic',
        date: start,
        minutes,
        previous: 0,
      });
      expect(same.outcome.deltaMinutes).toBe(0);
      s = edit(s, {
        type: 'aerobic',
        date: start,
        minutes: 0,
        previous: minutes,
      }).state;
      expect(fitnessProgress(s).overallMinutes).toBe(0);
      expect(verifyFitnessBalances(s)).toBe(true);
    },
  );
  it('preserves a session’s original credit when reference changes before removal', () => {
    let s = muscle(fresh()).state;
    const session = s.activities[0]!.muscles.legs!;
    const duplicate = muscle(s);
    expect(duplicate.outcome.deltaMinutes).toBe(0);
    s = settings(s, { muscles: { legs: { sessionMinutes: 30 } } });
    expect(fitnessProgress(s).overallMinutes).toBe(15);
    expect(s.activities[0]!.muscles.legs!.minutes).toBe(15);
    const removed = edit(s, {
      type: 'muscle',
      date: start,
      group: 'legs',
      done: false,
      sessionId: session.id,
      configId: s.configId,
    });
    expect(removed.outcome.deltaMinutes).toBe(-15);
    expect(fitnessProgress(removed.state).overallMinutes).toBe(0);
    expect(removed.outcome.celebrate).toBe(false);
  });
  it('charges every completed inactive calendar day exactly once, without weekly reset', () => {
    let s = edit(fresh(), {
      type: 'aerobic',
      date: start,
      minutes: 150,
      previous: 0,
    }).state;
    s = advanceFitness(s, addDays(start, 21));
    expect(s.days).toHaveLength(22);
    expect(fitnessProgress(s).overallMinutes).toBeCloseTo(150 - (21 * 360) / 7);
    expect(advanceFitness(s, addDays(start, 21))).toBe(s);
    expect(advanceFitness(s, addDays(start, 20))).toBe(s);
    expect(verifyFitnessBalances(s)).toBe(true);
  });
  it('keeps exact signed balances and opening snapshots during every target edit', () => {
    let s = advanceFitness(fresh(), addDays(start, 4));
    const old = structuredClone(s),
      balance = s.balanceUnits;
    s = settings(s, {
      aerobicWeekly: 300,
      muscles: { legs: { sessionMinutes: 20 }, arms: { enabled: false } },
    });
    expect(s.balanceUnits).toEqual(balance);
    expect(s.days).toEqual(old.days);
    expect(fitnessProgress(s).overallDays).not.toBe(
      fitnessProgress(old).overallDays,
    );
    const after = advanceFitness(s, addDays(start, 5));
    expect(after.balanceUnits.aerobic).toBe(balance.aerobic - 150);
    expect(after.balanceUnits.muscles.arms).toBe(balance.muscles.arms - 30);
    expect(after.days.at(-1)!.requirements.aerobic).toBe(300);
    expect(after.days.at(-1)!.requirements.muscles.arms).toBe(0);
    expect(verifyFitnessBalances(after)).toBe(true);
  });
  it('handles multiple same-day edits prospectively without changing that day’s requirement', () => {
    let s = fresh();
    s = settings(s, { aerobicWeekly: 200 });
    s = settings(s, { aerobicWeekly: 500 });
    s = settings(s, { muscles: { core: { enabled: false } } });
    expect(s.configs).toHaveLength(4);
    s = advanceFitness(s, addDays(start, 1));
    expect(s.balanceUnits.aerobic).toBe(-150);
    expect(s.days[1]!.requirements.aerobic).toBe(500);
    expect(s.days[1]!.requirements.muscles.core).toBe(0);
  });
  it('keeps disabled balances in the overall sum and resumes a re-enabled group', () => {
    let s = advanceFitness(fresh(), addDays(start, 2));
    s = muscle(s, 'arms').state;
    s = settings(s, { muscles: { arms: { enabled: false } } });
    s = advanceFitness(s, addDays(start, 3));
    const paused = s.balanceUnits.muscles.arms;
    s = advanceFitness(s, addDays(start, 10));
    expect(s.balanceUnits.muscles.arms).toBe(paused);
    const before = fitnessProgress(s).overallMinutes;
    s = settings(s, { muscles: { arms: { enabled: true } } });
    expect(s.balanceUnits.muscles.arms).toBe(paused);
    expect(fitnessProgress(s).overallMinutes).toBe(before);
    s = advanceFitness(s, addDays(start, 12));
    expect(s.balanceUnits.muscles.arms).toBe(paused - 30);
    expect(verifyFitnessBalances(s)).toBe(true);
  });
  it('does not create retroactive requirements when a previously untracked group is enabled', () => {
    const targets = defaultFitnessTargets();
    targets.muscles.legs.enabled = false;
    let s = advanceFitness(
      startFitness(start, 'Europe/Berlin', targets),
      addDays(start, 10),
    );
    expect(s.balanceUnits.muscles.legs).toBe(0);
    s = settings(s, { muscles: { legs: { enabled: true } } });
    expect(s.balanceUnits.muscles.legs).toBe(0);
    s = advanceFitness(s, addDays(start, 11));
    expect(s.balanceUnits.muscles.legs).toBe(0);
    s = advanceFitness(s, addDays(start, 12));
    expect(s.balanceUnits.muscles.legs).toBe(-30);
  });
  it('retains opening progress before same-day exercise and after settings changes', () => {
    let s = advanceFitness(fresh(), addDays(start, 3));
    expect(s.days.at(-1)!.openingDays).toBe(-3);
    const opening = structuredClone(s.days);
    s = edit(s, {
      type: 'aerobic',
      date: addDays(start, 3),
      minutes: 720 / 7,
      previous: 0,
    }).state;
    expect(fitnessProgress(s).overallDays).toBeCloseTo(-1);
    s = settings(s, { aerobicWeekly: 800 });
    expect(s.days).toEqual(opening);
    expect(fitnessDayCredits(s, addDays(start, 1))).toBe(0);
  });
  it('handles both DST transitions with calendar rather than 24-hour charging', () => {
    for (const date of ['2026-03-28', '2026-10-24']) {
      const s = advanceFitness(
        startFitness(date, 'Europe/Berlin'),
        addDays(date, 3),
      );
      expect(s.days).toHaveLength(4);
      expect(fitnessProgress(s).overallDays).toBe(-3);
      expect(verifyFitnessBalances(s)).toBe(true);
    }
    expect(fitnessDate('Europe/Berlin', new Date('2026-03-28T23:30:00Z'))).toBe(
      '2026-03-29',
    );
    expect(
      fitnessDate('America/Los_Angeles', new Date('2026-03-28T23:30:00Z')),
    ).toBe('2026-03-28');
  });
  it('counts distinct training dates in the last seven calendar days and treats fulfilled extra sessions neutrally', () => {
    let s = fresh();
    s = muscle(s).state;
    s = advanceFitness(s, addDays(start, 3));
    s = muscle(s).state;
    s = advanceFitness(s, addDays(start, 6));
    expect(fitnessTrainingDays(s, 'legs', addDays(start, 6))).toEqual([
      start,
      addDays(start, 3),
    ]);
    const extra = muscle(s);
    expect(extra.outcome).toMatchObject({ deltaMinutes: 15, celebrate: false });
    s = advanceFitness(extra.state, addDays(start, 7));
    expect(fitnessTrainingDays(s, 'legs', addDays(start, 7))).toEqual([
      addDays(start, 3),
      addDays(start, 6),
    ]);
  });
  it('celebrates genuine improvements even while still behind; corrections and target changes do not', () => {
    let s = advanceFitness(fresh(), addDays(start, 20));
    const increase = edit(s, {
      type: 'aerobic',
      date: addDays(start, 20),
      minutes: 10,
      previous: 0,
    });
    expect(increase.outcome.celebrate).toBe(true);
    expect(increase.outcome.toDays).toBeLessThan(0);
    s = increase.state;
    expect(
      edit(s, {
        type: 'aerobic',
        date: addDays(start, 20),
        minutes: 5,
        previous: 10,
      }).outcome.celebrate,
    ).toBe(false);
    expect(
      edit(s, { type: 'settings', fields: { aerobicWeekly: 400 } }).outcome
        .celebrate,
    ).toBe(false);
  });
  it('rejects concurrent numeric overwrites and stale session removals', () => {
    const s = edit(fresh(), {
      type: 'aerobic',
      date: start,
      minutes: 10,
      previous: 0,
    }).state;
    expect(() =>
      edit(s, { type: 'aerobic', date: start, minutes: 20, previous: 0 }),
    ).toThrow(/another device/);
    const trained = muscle(s).state;
    expect(() =>
      edit(trained, {
        type: 'muscle',
        date: start,
        group: 'legs',
        done: false,
        sessionId: crypto.randomUUID(),
        configId: trained.configId,
      }),
    ).toThrow(/another device/);
  });
  it('retains late offline activity on its original date without rewriting established opening snapshots', () => {
    let s = advanceFitness(fresh(), addDays(start, 4));
    const days = structuredClone(s.days);
    s = edit(s, {
      type: 'aerobic',
      date: start,
      minutes: 30,
      previous: 0,
    }).state;
    expect(s.days).toEqual(days);
    expect(fitnessDayCredits(s, start)).toBe(30);
    expect(verifyFitnessBalances(s)).toBe(true);
  });
  it.each([0, -1, NaN, Infinity, 1_000_001])('rejects invalid target %s', (n) =>
    expect(
      fitnessRequestSchema.safeParse({
        requestId: crypto.randomUUID(),
        action: { type: 'settings', fields: { aerobicWeekly: n } },
      }).success,
    ).toBe(false),
  );
  it('does not credit future or pre-tracking dates and detects ledger tampering', () => {
    expect(() =>
      edit(fresh(), {
        type: 'aerobic',
        date: addDays(start, 1),
        minutes: 1,
        previous: 0,
      }),
    ).toThrow(/calendar/);
    const s = fresh();
    s.balanceUnits.aerobic = 1;
    expect(verifyFitnessBalances(s)).toBe(false);
  });
});
