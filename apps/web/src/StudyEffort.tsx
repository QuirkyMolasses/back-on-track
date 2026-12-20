import { useState } from 'react';
import {
  MATERIAL_KINDS,
  materialCountPending,
  studyEffortComparison,
  type StudyEffortSample,
  type Workspace,
} from '../../../packages/domain/src/index';
import { durationText } from './PomodoroPage';
import { useWorkspaceSnapshot } from './useWorkspace';
import type { T } from './ui';

export function StudyEffort({
  workspace,
  samples,
  t,
}: {
  workspace: Workspace;
  samples: StudyEffortSample[];
  t: T;
}) {
  const { snapshot } = useWorkspaceSnapshot();
  const [selectedId, setSelectedId] = useState('');
  const [historyLimit, setHistoryLimit] = useState(20);
  const integration = snapshot?.integration?.courses;
  const pendingTotals = new Set(
    workspace.courses
      .filter((course) => {
        const sources = integration?.find(
          (source) => source.source_id === course.sourceId,
        )?.material_sources;
        return MATERIAL_KINDS.some((kind) =>
          materialCountPending(
            sources,
            kind,
            course.materialPlan?.[kind]?.total,
          ),
        );
      })
      .map((course) => course.id),
  );
  const rows = samples.length
    ? studyEffortComparison(
        workspace.courses,
        samples,
        snapshot?.documents,
        pendingTotals,
      )
    : [];
  const selected =
    rows.find((row) => row.course.id === selectedId) ??
    rows.find((row) => row.history.length > 0) ??
    rows[0];
  const { locale } = workspace.preferences;
  const number = new Intl.NumberFormat(locale, { maximumSignificantDigits: 4 });
  const date = new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Europe/Berlin',
  });
  const value = (amount: number | null | undefined) =>
    amount == null ? '—' : number.format(amount);
  const materialName = (kind: StudyEffortSample['kind']) =>
    t(kind === 'other' ? 'materialsOther' : kind);
  const courseNames = new Map([
    ...(snapshot?.archive.map(
      ({ course }) => [course.id, course.name] as const,
    ) ?? []),
    ...workspace.courses.map((course) => [course.id, course.name] as const),
  ]);
  return (
    <section className="panel" aria-labelledby="study-effort-heading">
      <h2 id="study-effort-heading">{t('effortTitle')}</h2>
      <p className="muted">{t('effortCourseHint')}</p>
      {!samples.length && <p>{t('effortEmpty')}</p>}
      {rows.length > 0 && (
        <div className="pace-table-wrapper">
          <table className="pace-table">
            <thead>
              <tr>
                <th scope="col">{t('effortCourse')}</th>
                <th scope="col">{t('effortCurrentPractical')}</th>
                <th scope="col">{t('effortCurrentMultiplier')}</th>
                <th scope="col">{t('effortSuggestedMultiplier')}</th>
                <th scope="col">{t('effortSuggestedPractical')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.course.id}>
                  <th scope="row">{row.course.name}</th>
                  <td>{value(row.course.ects)}</td>
                  <td>{value(1)}</td>
                  <td>{value(row.suggestedMultiplier)}</td>
                  <td>{value(row.suggestedPracticalWeight)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selected && (
        <>
          <label className="field effort-course-picker">
            <span>{t('effortMaterials')}</span>
            <select
              value={selected.course.id}
              onChange={(event) => setSelectedId(event.target.value)}
            >
              {rows.map(({ course }) => (
                <option key={course.id} value={course.id}>
                  {course.name}
                </option>
              ))}
            </select>
          </label>
          <p>
            {t('effortCorrelation')}{' '}
            <strong>{value(selected.correlation)}</strong>
            {' · '}
            {t('effortSampleCount').replace(
              '{count}',
              value(selected.history.length),
            )}
          </p>
          <p className="muted">{t('effortCorrelationHint')}</p>
          <p className="muted">{t('effortMaterialHint')}</p>
          <div className="pace-table-wrapper">
            <table className="pace-table">
              <thead>
                <tr>
                  <th scope="col">{t('effortMaterial')}</th>
                  <th scope="col">{t('effortRecordedTime')}</th>
                  <th scope="col">{t('effortUnits')}</th>
                  <th scope="col">{t('effortMinutesPerUnit')}</th>
                  <th scope="col">{t('effortCurrentWeight')}</th>
                  <th scope="col">{t('effortSuggestedWeight')}</th>
                </tr>
              </thead>
              <tbody>
                {selected.materials
                  .filter((row) => row.total > 0 || row.units > 0)
                  .map((row) => (
                    <tr key={row.kind}>
                      <th scope="row">{materialName(row.kind)}</th>
                      <td>
                        {row.units > 0
                          ? durationText(row.milliseconds / 1000)
                          : '—'}
                      </td>
                      <td>{value(row.units || null)}</td>
                      <td>
                        {value(
                          row.millisecondsPerUnit === null
                            ? null
                            : row.millisecondsPerUnit / 60_000,
                        )}
                      </td>
                      <td>{value(row.unitWeight)}</td>
                      <td>{value(row.suggestedWeight)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {samples.length > 0 && (
        <details className="effort-history">
          <summary>{t('effortHistory')}</summary>
          <div className="pace-table-wrapper">
            <table className="pace-table">
              <thead>
                <tr>
                  <th scope="col">{t('effortWhen')}</th>
                  <th scope="col">{t('effortCourse')}</th>
                  <th scope="col">{t('effortMaterial')}</th>
                  <th scope="col">{t('effortRecordedTime')}</th>
                  <th scope="col">{t('effortUnits')}</th>
                  <th scope="col">{t('effortRecordedWork')}</th>
                </tr>
              </thead>
              <tbody>
                {[...samples]
                  .sort((a, b) => b.at - a.at)
                  .slice(0, historyLimit)
                  .map((sample) => (
                    <tr key={sample.id}>
                      <td>{date.format(sample.at)}</td>
                      <td>
                        {courseNames.get(sample.courseId) ??
                          t('effortRemovedCourse')}
                      </td>
                      <td>{materialName(sample.kind)}</td>
                      <td>{durationText(sample.milliseconds / 1000)}</td>
                      <td>{value(sample.units)}</td>
                      <td>{value(sample.assignedWork)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
          {historyLimit < samples.length && (
            <button
              className="secondary"
              onClick={() => setHistoryLimit(historyLimit + 20)}
            >
              {t('effortShowMore')}
            </button>
          )}
        </details>
      )}
    </section>
  );
}
