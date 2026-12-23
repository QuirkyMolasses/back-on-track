import { describe, expect, it } from 'vitest';
import {
  freshPomodoro,
  changePomodoro,
  samplePomodoro,
  remainingTime,
  inOvertime,
  overtimeTime,
  mergeStudyIntervals,
  studyTimeByDay,
  completedWorkDelta,
  completedWorkMeasurement,
  productivityDays,
  productivitySummary,
  emptyWorkspace,
  setMaterialCompleted,
  setMaterialWeight,
  reconcileMaterialEditorChange,
  pomodoroStateSchema,
  type StudyInterval,
} from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';

const minute = 60_000;
const base = Date.parse('2026-01-10T12:00:00Z');
const interval = (
  start: number,
  end: number,
  id = crypto.randomUUID(),
): StudyInterval => ({ id, start, end });
describe('Pomodoro accounting', () => {
  it('counts 10 minutes, rewinds 5, then counts 20 more as 30 actual study minutes', () => {
    const start = changePomodoro(freshPomodoro(), 'start', base).state;
    const rewind = changePomodoro(
      start,
      { remainingMs: 20 * minute },
      base + 10 * minute,
    );
    const finish = samplePomodoro(rewind.state, base + 30 * minute);
    // The phase stays; its overtime begins.
    expect(finish.state).toMatchObject({
      phase: 'study',
      status: 'running',
      remainingMs: 0,
      overtimeMs: 0,
    });
    const days = studyTimeByDay([rewind.interval!, finish.interval!]);
    expect(days).toEqual([{ date: '2026-01-10', seconds: 30 * 60 }]);
  });
  it('excludes pauses, breaks, and skipped time while retaining time across resets and stop', () => {
    let state = changePomodoro(freshPomodoro(), 'start', base).state;
    const paused = changePomodoro(state, 'pause', base + 2 * minute);
    state = changePomodoro(paused.state, 'start', base + 12 * minute).state;
    const reset = changePomodoro(
      state,
      { remainingMs: 25 * minute },
      base + 13 * minute,
    );
    const stopped = changePomodoro(reset.state, 'stop', base + 14 * minute);
    expect(
      studyTimeByDay([paused.interval!, reset.interval!, stopped.interval!])[0]!
        .seconds,
    ).toBe(240);
    expect(stopped.state).toMatchObject({
      phase: 'study',
      status: 'paused',
      remainingMs: 25 * minute,
    });
    const breakState = changePomodoro(
      changePomodoro(freshPomodoro(), 'start', base).state,
      'next',
      base + 25 * minute,
    ).state;
    expect(breakState).toMatchObject({ phase: 'break', status: 'running' });
    const over = samplePomodoro(breakState, base + 30 * minute);
    expect(over.interval).toBeNull();
    // Overtime of a break is not study time either.
    const later = samplePomodoro(over.state, base + 33 * minute);
    expect(later).toMatchObject({ interval: null, completed: null });
    expect(overtimeTime(later.state, base + 33 * minute)).toBe(3 * minute);
    expect(remainingTime(paused.state, base + 200 * minute)).toBe(23 * minute);
  });
  it('stops at the first boundary after sleep instead of reconstructing unattended cycles', () => {
    const state = changePomodoro(freshPomodoro(), 'start', base).state;
    const recovered = samplePomodoro(state, base + 8 * 3600_000, base + minute);
    expect(recovered.state).toMatchObject({
      phase: 'study',
      status: 'waiting',
      overtimeMs: 0,
    });
    expect(recovered.interval!.end - recovered.interval!.start).toBe(
      25 * minute,
    );
    expect(
      samplePomodoro(recovered.state, base + 9 * 3600_000).interval,
    ).toBeNull();
  });
  it('advances a phase without crediting skipped time and identifies its completion sound', () => {
    const state = changePomodoro(freshPomodoro(), 'start', base).state;
    const next = changePomodoro(state, { remainingMs: 0 }, base + 3 * minute);
    expect(next.state).toMatchObject({
      phase: 'study',
      status: 'running',
      overtimeMs: 0,
    });
    expect(next.completed).toBe(state.phaseId);
    expect(studyTimeByDay([next.interval!])[0]!.seconds).toBe(180);
  });
  it('uses chosen study and break lengths and keeps them across phases', () => {
    const lengths = { studyMs: 50 * minute, breakMs: 10 * minute };
    const set = changePomodoro(freshPomodoro(), { lengths }, base).state;
    expect(set).toMatchObject({ ...lengths, remainingMs: 50 * minute });
    expect(pomodoroStateSchema.parse(set)).toEqual(set);
    const started = changePomodoro(set, 'start', base).state;
    // A 50-minute block counts in full, then the break lasts 10 minutes.
    const done = samplePomodoro(started, base + 50 * minute);
    expect(studyTimeByDay([done.interval!])[0]!.seconds).toBe(50 * 60);
    const rest = changePomodoro(done.state, 'next', base + 50 * minute).state;
    expect(rest).toMatchObject({
      phase: 'break',
      remainingMs: 10 * minute,
      ...lengths,
    });
    expect(
      changePomodoro(rest, 'stop', base + 51 * minute).state,
    ).toMatchObject({ phase: 'study', remainingMs: 50 * minute, ...lengths });
  });
  it('keeps the time of a phase in progress when the lengths change', () => {
    const started = changePomodoro(freshPomodoro(), 'start', base).state;
    const shorter = changePomodoro(
      started,
      { lengths: { studyMs: 20 * minute, breakMs: 5 * minute } },
      base + 10 * minute,
    ).state;
    expect(shorter.status).toBe('running');
    expect(remainingTime(shorter, base + 10 * minute)).toBe(15 * minute);
    const cut = changePomodoro(
      started,
      { lengths: { studyMs: 5 * minute, breakMs: 5 * minute } },
      base + 10 * minute,
    ).state;
    expect(remainingTime(cut, base + 10 * minute)).toBe(5 * minute);
    expect(() =>
      changePomodoro(
        started,
        { lengths: { studyMs: 181 * minute, breakMs: 5 * minute } },
        base,
      ),
    ).toThrow();
    // A timer saved before lengths existed keeps 25 and 5 minutes.
    expect(pomodoroStateSchema.parse(freshPomodoro('break')).remainingMs).toBe(
      5 * minute,
    );
  });
  it('counts study overtime, in pieces, until the phase is ended', () => {
    const started = changePomodoro(freshPomodoro(), 'start', base).state;
    const over = samplePomodoro(started, base + 25 * minute);
    expect(pomodoroStateSchema.parse(over.state)).toEqual(over.state);
    // Seen again and again, so it runs on past one interval's length.
    const intervals = [over.interval!];
    let state = over.state;
    for (let at = 26; at <= 225; at++) {
      const next = samplePomodoro(state, base + at * minute);
      intervals.push(next.interval!);
      state = pomodoroStateSchema.parse(next.state);
      expect(next.completed).toBeNull();
    }
    expect(new Set(intervals.map(({ id }) => id)).size).toBeGreaterThan(3);
    expect(overtimeTime(state, base + 225 * minute)).toBe(200 * minute);
    expect(studyTimeByDay(intervals)[0]!.seconds).toBe(225 * 60);
    const ended = changePomodoro(state, 'next', base + 225 * minute).state;
    expect(ended).toMatchObject({ phase: 'break', remainingMs: 5 * minute });
    expect(inOvertime(ended)).toBe(false);
  });
  it('pauses and resumes overtime, and leaves it when time is added', () => {
    const started = changePomodoro(freshPomodoro(), 'start', base).state;
    const over = samplePomodoro(started, base + 25 * minute).state;
    const paused = changePomodoro(over, 'pause', base + 27 * minute);
    expect(paused.state).toMatchObject({
      status: 'paused',
      overtimeMs: 2 * minute,
    });
    expect(paused.interval!.end - paused.interval!.start).toBe(2 * minute);
    const resumed = changePomodoro(
      paused.state,
      'start',
      base + 40 * minute,
    ).state;
    expect(overtimeTime(resumed, base + 41 * minute)).toBe(3 * minute);
    const longer = changePomodoro(
      resumed,
      { remainingMs: minute },
      base + 41 * minute,
    ).state;
    expect(inOvertime(longer)).toBe(false);
    expect(longer.phaseId).not.toBe(over.phaseId);
    expect(remainingTime(longer, base + 41 * minute)).toBe(minute);
  });
  it('ends a phase early and does not count overtime while the device slept', () => {
    const started = changePomodoro(freshPomodoro(), 'start', base).state;
    const early = changePomodoro(started, 'next', base + 10 * minute);
    expect(early.interval!.end - early.interval!.start).toBe(10 * minute);
    expect(early.state).toMatchObject({ phase: 'break', status: 'running' });
    expect(early.completed).toBeNull();
    const over = samplePomodoro(started, base + 25 * minute).state;
    const woken = samplePomodoro(over, base + 8 * 3600_000, base + 30 * minute);
    expect(woken.interval!.end - woken.interval!.start).toBe(5 * minute);
    expect(woken.state).toMatchObject({
      status: 'waiting',
      overtimeMs: 5 * minute,
    });
  });
  it('merges retried checkpoints and overlapping devices without deduplicating later rewound study', () => {
    const a = interval(base, base + 10 * minute);
    const rows = mergeStudyIntervals(
      [a],
      [
        { ...a, end: base + 15 * minute },
        interval(base + 5 * minute, base + 20 * minute),
        interval(base + 20 * minute, base + 25 * minute),
      ],
    );
    expect(studyTimeByDay(rows)[0]!.seconds).toBe(25 * 60);
  });
  it('splits real elapsed time at Berlin midnight across DST', () => {
    const start = Date.parse('2026-10-24T21:55:00Z'),
      end = start + 10 * minute;
    expect(studyTimeByDay([interval(start, end)])).toEqual([
      { date: '2026-10-24', seconds: 300 },
      { date: '2026-10-25', seconds: 300 },
    ]);
    const spring = Date.parse('2026-03-29T00:55:00Z');
    expect(
      studyTimeByDay([interval(spring, spring + 20 * minute)])[0]!.seconds,
    ).toBe(1200);
  });
});
describe('completed weighted work', () => {
  const workspace = () => ({
    ...emptyWorkspace(),
    courses: [
      fixtureCourse({
        ects: 6,
        items: [],
        categories: [],
        materialPlan: { lectures: { total: 10, completed: 2, weight: 3 } },
      }),
    ],
  });
  it('records signed actual completion changes once with material weights', () => {
    const before = workspace();
    const after = {
      ...before,
      courses: [setMaterialCompleted(before.courses[0]!, 'lectures', 4.5)],
    };
    expect(completedWorkDelta(before, after)).toBeCloseTo(1.5);
    expect(completedWorkDelta(after, before)).toBeCloseTo(-1.5);
    const weighted = setMaterialWeight(before.courses[0]!, 'lectures', 5);
    expect(completedWorkDelta(before, { ...before, courses: [weighted] })).toBe(
      0,
    );
    expect(
      completedWorkDelta(before, {
        ...before,
        courses: [setMaterialCompleted(weighted, 'lectures', 4.5)],
      }),
    ).toBeCloseTo(1.5);
  });
  it('does not count creation, imports, archiving, totals or reclassification as work', () => {
    const before = workspace();
    expect(completedWorkDelta(emptyWorkspace(), before)).toBe(0);
    expect(completedWorkDelta(before, emptyWorkspace())).toBe(0);
    const after = structuredClone(before);
    after.courses[0]!.materialPlan!.lectures!.total = 20;
    expect(completedWorkDelta(before, after)).toBe(0);
    const course = fixtureCourse({
      materialPlan: {
        lectures: { total: 10, completed: 7 },
        tutorials: { total: 2, completed: 0 },
      },
    });
    course.categories[0]!.name = 'Vorlesungen';
    course.items[0]!.title = 'Vorlesung 1';
    const moved = reconcileMaterialEditorChange(course, {
      ...course,
      categories: course.categories.map((c) => ({ ...c, name: 'Tutorien' })),
      items: course.items.map((i) => ({ ...i, overrides: ['categoryId'] })),
    });
    expect(
      completedWorkDelta(
        { ...before, courses: [course] },
        { ...before, courses: [moved] },
      ),
    ).toBe(0);
  });
  it('handles aggregate edits that also change individual completion without double counting', () => {
    const course = fixtureCourse({ ects: 6 });
    course.categories[0]!.name = 'Vorlesungen';
    course.items[0]!.title = 'Vorlesung 1';
    const after = setMaterialCompleted(
      setMaterialWeight(course, 'lectures', 3),
      'lectures',
      0.9,
    );
    expect(
      completedWorkDelta(
        { ...emptyWorkspace(), courses: [course] },
        { ...emptyWorkspace(), courses: [after] },
      ),
    ).toBeCloseTo(1.8);
  });
  it('gives equal-ECTS courses the same output budget regardless of material counts or weight scale', () => {
    const small = fixtureCourse({
      ects: 6,
      items: [],
      categories: [],
      materialPlan: { lectures: { total: 10, completed: 0, weight: 1 } },
    });
    const large = fixtureCourse({
      ects: 6,
      items: [],
      categories: [],
      materialPlan: { lectures: { total: 1000, completed: 0, weight: 1000 } },
    });
    const before = { ...emptyWorkspace(), courses: [small, large] };
    expect(
      completedWorkDelta(before, {
        ...before,
        courses: [setMaterialCompleted(small, 'lectures', 10), large],
      }),
    ).toBeCloseTo(6);
    expect(
      completedWorkDelta(before, {
        ...before,
        courses: [small, setMaterialCompleted(large, 'lectures', 1000)],
      }),
    ).toBeCloseTo(6);
    expect(
      completedWorkDelta(before, {
        ...before,
        courses: [small, setMaterialCompleted(large, 'lectures', 500)],
      }),
    ).toBeCloseTo(3);
  });
  it('uses internal relative weights and divides by the complete course workload', () => {
    const course = fixtureCourse({
      ects: 6,
      items: [],
      categories: [],
      materialPlan: {
        lectures: { total: 10, completed: 0, weight: 2 },
        worksheets: { total: 20, completed: 0, weight: 0.5 },
      },
    });
    const before = { ...emptyWorkspace(), courses: [course] };
    expect(
      completedWorkDelta(before, {
        ...before,
        courses: [setMaterialCompleted(course, 'lectures', 5)],
      }),
    ).toBeCloseTo(2);
    expect(
      completedWorkDelta(before, {
        ...before,
        courses: [setMaterialCompleted(course, 'worksheets', 10)],
      }),
    ).toBeCloseTo(1);
    const scaled = structuredClone(course);
    scaled.materialPlan!.lectures!.weight = 200;
    scaled.materialPlan!.worksheets!.weight = 50;
    expect(
      completedWorkDelta(
        { ...before, courses: [scaled] },
        { ...before, courses: [setMaterialCompleted(scaled, 'lectures', 5)] },
      ),
    ).toBeCloseTo(2);
  });
  it('treats ECTS edits as metadata and marks missing-ECTS progress as unmeasured', () => {
    const before = workspace();
    const old = before.courses[0]!;
    const credits = { ...old, ects: 12 };
    expect(completedWorkDelta(before, { ...before, courses: [credits] })).toBe(
      0,
    );
    const missing = { ...old, ects: null };
    expect(
      completedWorkMeasurement(
        { ...before, courses: [missing] },
        { ...before, courses: [setMaterialCompleted(missing, 'lectures', 4)] },
      ),
    ).toEqual({ weight: 0, incomplete: true });
    const excluded = { ...old, ects: 0 };
    expect(
      completedWorkMeasurement(
        { ...before, courses: [excluded] },
        { ...before, courses: [setMaterialCompleted(excluded, 'lectures', 4)] },
      ),
    ).toEqual({ weight: 0, incomplete: false });
    const updated = {
      ...credits,
      materialPlan: { lectures: { total: 20, completed: 4, weight: 30 } },
    };
    expect(
      completedWorkDelta(before, { ...before, courses: [updated] }),
    ).toBeCloseTo(1.2);
  });
});
describe('study productivity', () => {
  it('uses weighted totals, includes known zero days, and reports Pearson correlation only with enough variation', () => {
    const days = [1, 2, 3].map((value) => ({
      date: `2026-01-0${value}`,
      studySeconds: value * 3600,
      weight: value * 2,
      ratio: 2,
      complete: true,
    }));
    expect(productivitySummary(days)).toMatchObject({
      n: 3,
      ratio: 2,
      correlation: 1,
      hours: 6,
      weight: 12,
    });
    expect(productivitySummary(days.slice(0, 2)).correlation).toBeNull();
    expect(
      productivitySummary(days.map((d) => ({ ...d, studySeconds: 0 })))
        .correlation,
    ).toBeNull();
    const started = Date.parse('2026-01-01T15:00:00Z');
    const rows = productivityDays(
      {
        trackingStartedAt: started,
        workUnit: 'ects',
        productivityStartedAt: started,
        intervals: [
          interval(
            Date.parse('2026-01-02T12:00:00Z'),
            Date.parse('2026-01-02T12:25:00Z'),
          ),
        ],
        work: [{ date: '2026-01-02', weight: -2 }],
      },
      '2026-01-04',
    );
    expect(rows[0]).toMatchObject({ complete: false, ratio: null });
    expect(rows[1]!.ratio).toBeCloseTo(-4.8);
    expect(rows[2]).toMatchObject({
      studySeconds: 0,
      weight: 0,
      ratio: null,
      complete: true,
    });
  });
  it('keeps old study hours while excluding raw units and missing-ECTS days from ratios and correlation', () => {
    const start = Date.parse('2026-01-01T12:00:00Z');
    const snapshot = {
      trackingStartedAt: start,
      workUnit: 'ects' as const,
      productivityStartedAt: Date.parse('2026-01-03T12:00:00Z'),
      intervals: [
        interval(
          Date.parse('2026-01-02T12:00:00Z'),
          Date.parse('2026-01-02T12:25:00Z'),
        ),
      ],
      work: [
        { date: '2026-01-02', weight: 1000000 },
        { date: '2026-01-03', weight: 1 },
        { date: '2026-01-04', weight: 2, incomplete: true },
      ],
    };
    const days = productivityDays(snapshot, '2026-01-06');
    expect(days[1]).toMatchObject({
      studySeconds: 1500,
      weight: null,
      ratio: null,
      complete: false,
      reason: 'legacy',
    });
    expect(days[2]).toMatchObject({
      weight: 1,
      complete: false,
      reason: 'partial',
    });
    expect(days[3]).toMatchObject({
      weight: null,
      complete: false,
      reason: 'missing-ects',
    });
    expect(days[4]).toMatchObject({ weight: 0, complete: true });
    expect(productivitySummary(days)).toMatchObject({
      n: 1,
      weight: 0,
      correlation: null,
    });
    expect(
      productivityDays(
        { ...snapshot, workUnit: undefined },
        '2026-01-06',
      ).every((day) => day.weight === null && !day.complete),
    ).toBe(true);
  });
});
