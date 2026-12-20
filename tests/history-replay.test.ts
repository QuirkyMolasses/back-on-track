import { expect, it } from 'vitest';
import { fixtureCourse } from './helpers';
import {
  capturePaceHistory,
  replayPaceHistoryEntry,
  replayLocalPaceHistory,
  dailyReplayedWork,
  productivityDays,
  dailyPaceHistory,
  coursePace,
  materialPaces,
  type RawPaceHistoryEntry,
} from '../packages/domain/src/index';
const course = fixtureCourse({
  ects: 6,
  items: [],
  categories: [],
  materialPlan: { lectures: { total: 10, completed: 2, weight: 1 } },
});
function raw(
  date: string,
  completed: number,
  weight = 1,
  total = 10,
): RawPaceHistoryEntry {
  return {
    date,
    capturedAt: `${date}T18:00:00Z`,
    documents: [],
    courses: [
      { ...course, materialPlan: { lectures: { total, completed, weight } } },
    ],
  };
}
it('rebuilds daily output from original counts, excluding metadata changes and retaining signed corrections', () => {
  const source = [
    raw('2026-01-10', 2),
    raw('2026-01-11', 5),
    raw('2026-01-12', 5, 1000),
    raw('2026-01-13', 6, 1000),
    raw('2026-01-14', 4, 1000),
    raw('2026-01-15', 4, 1000, 20),
    raw('2026-01-16', 8, 1000, 20),
  ];
  const replay = source.map((entry, index) =>
    replayPaceHistoryEntry(entry, source[index - 1] ?? null),
  );
  expect(replay[0]!.recalculatedWork).toEqual({
    weight: null,
    reason: 'baseline',
  });
  replay
    .slice(1)
    .forEach((entry, index) =>
      expect(entry.recalculatedWork!.weight).toBeCloseTo(
        [1.8, 0, 0.6, -1.2, 0, 1.2][index]!,
      ),
    );
  expect(dailyReplayedWork(replay, '2026-01-19').slice(-2)).toEqual([
    { date: '2026-01-17', weight: 0 },
    { date: '2026-01-18', weight: 0 },
  ]);
  expect(source[1]!.courses[0]!.materialPlan!.lectures!.completed).toBe(5);
});
it('replaces stale local calculations, keeps final daily inputs and reports unavailable original inputs honestly', () => {
  const first = raw('2026-01-10', 2),
    next = raw('2026-01-11', 5);
  const captured = (entry: RawPaceHistoryEntry) =>
    capturePaceHistory(
      entry.courses,
      entry.documents,
      new Date(entry.capturedAt),
      true,
    );
  const initial = captured(first),
    final = captured(next);
  final.courses[0]!.actual = 0.999;
  final.recalculatedWork = { weight: 1000000 };
  const morning = {
    ...captured(raw('2026-01-11', 3)),
    capturedAt: '2026-01-11T08:00:00Z',
  };
  const result = replayLocalPaceHistory([final, initial, morning]);
  expect(result).toHaveLength(2);
  expect(result[1]!.courses[0]!.actual).toBe(0.5);
  expect(result[1]!.recalculatedWork!.weight).toBeCloseTo(1.8);
  const noInputs = { ...initial, inputs: undefined };
  expect(
    replayLocalPaceHistory([noInputs, final]).map(
      (entry) => entry.recalculatedWork,
    ),
  ).toEqual([
    { weight: null, reason: 'missing-inputs' },
    { weight: null, reason: 'missing-inputs' },
  ]);
});
it('restores days before the unit upgrade, ignoring old ledger totals and preserving time coverage', () => {
  const previous = raw('2026-01-10', 2),
    current = raw('2026-01-11', 5);
  const history = [
    replayPaceHistoryEntry(previous, null),
    replayPaceHistoryEntry(current, previous),
  ];
  const start = Date.parse('2026-01-11T12:00:00Z');
  const snapshot = {
    trackingStartedAt: Date.parse('2026-01-10T12:00:00Z'),
    workUnit: 'ects' as const,
    productivityStartedAt: Date.parse('2026-01-20T12:00:00Z'),
    intervals: [{ id: crypto.randomUUID(), start, end: start + 900000 }],
    work: [{ date: '2026-01-11', weight: 1000000, incomplete: true }],
  };
  const days = productivityDays(
    snapshot,
    '2026-01-13',
    dailyReplayedWork(history, '2026-01-13'),
  );
  expect(days[0]).toMatchObject({ weight: null, reason: 'baseline' });
  expect(days[1]).toMatchObject({
    studySeconds: 900,
    complete: true,
    recalculated: true,
  });
  expect(days[1]!.weight).toBeCloseTo(1.8);
  expect(days[1]!.ratio).toBeCloseTo(7.2);
  expect(days[2]).toMatchObject({ weight: 0, complete: true });
  const untracked = productivityDays(
    { ...snapshot, trackingStartedAt: Date.parse('2026-01-12T12:00:00Z') },
    '2026-01-13',
    dailyReplayedWork(history, '2026-01-13'),
  );
  expect(untracked[1]).toMatchObject({
    studySeconds: null,
    reason: 'study-untracked',
    complete: false,
  });
  expect(untracked[1]!.weight).toBeCloseTo(1.8);
});
it('does not invent initial progress or ECTS and ignores archives and ECTS-only edits', () => {
  const previous = raw('2026-01-10', 2),
    current = raw('2026-01-11', 5);
  current.courses[0]!.ects = null;
  expect(replayPaceHistoryEntry(current, previous).recalculatedWork).toEqual({
    weight: null,
    reason: 'missing-ects',
  });
  current.courses[0]!.ects = 12;
  current.courses[0]!.materialPlan!.lectures!.completed = 2;
  expect(replayPaceHistoryEntry(current, previous).recalculatedWork).toEqual({
    weight: 0,
  });
  expect(
    replayPaceHistoryEntry({ ...current, courses: [] }, previous)
      .recalculatedWork,
  ).toEqual({ weight: 0 });
  const added = {
    ...current,
    courses: [...current.courses, { ...course, id: crypto.randomUUID() }],
  };
  expect(replayPaceHistoryEntry(added, previous).recalculatedWork).toEqual({
    weight: null,
    reason: 'baseline',
  });
});
it('uses the same elapsed-time deficit live, per material, and at historical day end', () => {
  const completed = {
    ...course,
    startDate: '2026-01-01',
    examDate: '2026-02-07',
    materialPlan: { lectures: { total: 10, completed: 10, weight: 1 } },
  };
  expect(coursePace(completed, '2026-02-03').days).toBe(-3);
  expect(materialPaces(completed, '2026-02-03').lectures.days).toBe(-3);
  const saved = capturePaceHistory(
    [completed],
    [],
    new Date('2026-02-01T18:00:00Z'),
  );
  expect(
    dailyPaceHistory([saved], '2026-02-04', {
      anchor: 'each-exam',
      days: 7,
    }).map((day) => day.days),
  ).toEqual([-2, -3, -4]);
  expect(
    coursePace(
      {
        ...completed,
        mode: 'track',
        materialPlan: {
          ...completed.materialPlan,
          trackDeadline: '2026-01-31',
        },
      },
      '2026-02-03',
    ).days,
  ).toBe(-3);
  expect(
    coursePace(
      {
        ...completed,
        startDate: '2028-02-28',
        examDate: '2028-02-29',
        bufferDays: 0,
      },
      '2028-03-01',
    ).days,
  ).toBe(-1);
});
