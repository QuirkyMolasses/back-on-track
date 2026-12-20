import { z } from 'zod';
import { MATERIAL_PROGRESS_KINDS } from './material-kinds';
import { materialPlanningStats } from './material-summary';
import type { Course } from './model';
import type { StoredDocument } from './integration';

export const studyEffortSampleSchema = z
  .object({
    id: z.string().uuid(),
    courseId: z.string().uuid(),
    kind: z.enum(MATERIAL_PROGRESS_KINDS),
    at: z.number().int().positive().max(4_102_444_800_000),
    milliseconds: z.number().int().positive().max(4_102_444_800_000),
    units: z.number().positive().max(10000),
    assignedWork: z.number().min(-100_000_000).max(100_000_000),
  })
  .strict();
export type StudyEffortSample = z.infer<typeof studyEffortSampleSchema>;

function effortCorrelation(samples: StudyEffortSample[]) {
  if (samples.length < 3) return null;
  const meanTime =
    samples.reduce((sum, sample) => sum + sample.milliseconds, 0) /
    samples.length;
  const meanWork =
    samples.reduce((sum, sample) => sum + sample.assignedWork, 0) /
    samples.length;
  let timeVariance = 0,
    workVariance = 0,
    covariance = 0;
  for (const sample of samples) {
    const time = sample.milliseconds - meanTime;
    const work = sample.assignedWork - meanWork;
    timeVariance += time * time;
    workVariance += work * work;
    covariance += time * work;
  }
  if (!timeVariance || !workVariance) return null;
  return Math.max(
    -1,
    Math.min(1, covariance / Math.sqrt(timeVariance * workVariance)),
  );
}

export function studyEffortComparison(
  courses: Course[],
  samples: StudyEffortSample[],
  documents?: StoredDocument[],
  pendingTotals = new Set<string>(),
) {
  const byCourse = new Map<string, StudyEffortSample[]>();
  for (const sample of samples) {
    const history = byCourse.get(sample.courseId) ?? [];
    history.push(sample);
    byCourse.set(sample.courseId, history);
  }
  const comparison = courses.map((course) => {
    const history = byCourse.get(course.id) ?? [];
    const plan = materialPlanningStats(course, documents);
    const materials = MATERIAL_PROGRESS_KINDS.map((kind) => {
      const { total, unitWeight } = plan[kind];
      const entries = history.filter((sample) => sample.kind === kind);
      const units = entries.reduce((sum, sample) => sum + sample.units, 0);
      const milliseconds = entries.reduce(
        (sum, sample) => sum + sample.milliseconds,
        0,
      );
      const millisecondsPerUnit = units > 0 ? milliseconds / units : null;
      return {
        kind,
        total,
        unitWeight,
        units,
        milliseconds,
        millisecondsPerUnit,
      };
    });
    const planned = materials.filter((material) => material.total > 0);
    const measured = planned.filter(
      (material) => material.millisecondsPerUnit !== null,
    );
    // Keep the measured portion of the current material-weight budget on the same scale.
    const weightBudget = measured.reduce(
      (sum, row) => sum + row.total * row.unitWeight,
      0,
    );
    const projectedTime = measured.reduce(
      (sum, row) => sum + row.total * row.millisecondsPerUnit!,
      0,
    );
    const materialScale =
      measured.length >= 2 && weightBudget > 0
        ? weightBudget / projectedTime
        : null;
    return {
      course,
      history,
      correlation: effortCorrelation(history),
      projectedTime:
        projectedTime > 0 &&
        measured.length === planned.length &&
        !pendingTotals.has(course.id)
          ? projectedTime
          : null,
      materials: materials.map((row) => ({
        ...row,
        suggestedWeight:
          materialScale !== null &&
          row.total > 0 &&
          row.millisecondsPerUnit !== null
            ? row.millisecondsPerUnit * materialScale
            : null,
      })),
    };
  });
  const measuredCourses = comparison.filter(
    (row) => row.projectedTime !== null && (row.course.ects ?? 0) > 0,
  );
  const ectsBudget = measuredCourses.reduce(
    (sum, row) => sum + row.course.ects!,
    0,
  );
  const totalTime = measuredCourses.reduce(
    (sum, row) => sum + row.projectedTime!,
    0,
  );
  const courseScale =
    measuredCourses.length >= 2 ? ectsBudget / totalTime : null;
  return comparison.map((row) => {
    const ects = row.course.ects ?? null;
    const suggestedPracticalWeight =
      courseScale !== null &&
      row.projectedTime !== null &&
      ects !== null &&
      ects > 0
        ? row.projectedTime * courseScale
        : null;
    return {
      ...row,
      suggestedPracticalWeight,
      suggestedMultiplier:
        suggestedPracticalWeight === null
          ? null
          : suggestedPracticalWeight / ects!,
    };
  });
}
