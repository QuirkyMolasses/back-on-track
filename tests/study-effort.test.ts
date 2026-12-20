import { expect, it } from 'vitest';
import {
  studyEffortComparison,
  type StudyEffortSample,
} from '../packages/domain/src/index';
import { fixtureCourse } from './helpers';

it('estimates proportional weights from measured time while preserving each comparison budget', () => {
  const first = fixtureCourse({
    ects: 6,
    categories: [],
    items: [],
    materialPlan: {
      lectures: { total: 4, weight: 2 },
      worksheets: { total: 2, weight: 2 },
    },
  });
  const second = fixtureCourse({
    ects: 6,
    categories: [],
    items: [],
    materialPlan: { lectures: { total: 4, weight: 1 } },
  });
  const sample = (
    courseId: string,
    kind: StudyEffortSample['kind'],
    units: number,
    minutes: number,
    assignedWork: number,
  ): StudyEffortSample => ({
    id: crypto.randomUUID(),
    at: Date.now(),
    courseId,
    kind,
    units,
    milliseconds: minutes * 60_000,
    assignedWork,
  });
  const samples = [
    sample(first.id, 'lectures', 0.5, 5, 1),
    sample(first.id, 'lectures', 1.5, 15, 3),
    sample(first.id, 'worksheets', 1, 40, 2),
    sample(second.id, 'lectures', 1, 15, 1),
  ];
  const [a, b] = studyEffortComparison([first, second], samples);
  expect(a?.materials.find((row) => row.kind === 'lectures')).toMatchObject({
    unitWeight: 2,
    suggestedWeight: 1,
    units: 2,
    millisecondsPerUnit: 600_000,
  });
  expect(
    a?.materials.find((row) => row.kind === 'worksheets')?.suggestedWeight,
  ).toBe(4);
  expect(a?.suggestedPracticalWeight).toBeCloseTo(8);
  expect(b?.suggestedPracticalWeight).toBeCloseTo(4);
  expect(a?.suggestedMultiplier).toBeCloseTo(4 / 3);
  expect(b?.suggestedMultiplier).toBeCloseTo(2 / 3);
  expect(a?.correlation).toBeCloseTo(0.27735);
  expect(b?.correlation).toBeNull();
  expect(first.materialPlan?.lectures?.weight).toBe(2);
  expect(
    studyEffortComparison(
      [first, second],
      samples,
      undefined,
      new Set([first.id]),
    ).every((row) => row.suggestedMultiplier === null),
  ).toBe(true);
});
