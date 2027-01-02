import { useRef, useState } from 'react';
import {
  BookOpen,
  ClipboardList,
  FileText,
  Ellipsis,
  Minus,
  Plus,
  Users,
} from 'lucide-react';
import {
  MATERIAL_KINDS,
  materialSummary,
  materialCountPending,
  materialCompletion,
  observedMaterialSummary,
  setMaterialTotal,
  resetMaterialPlan,
  materialPaces,
  materialPlanningStats,
  setMaterialCompleted,
  setMaterialWeight,
  resetMaterialWeight,
  type Course,
  type MaterialProgressKind,
  type StudyEffortSample,
} from '../../../packages/domain/src/index';
import { useWorkspaceSnapshot } from './useWorkspace';
import type { T } from './ui';
import { errorText } from './ui';
import { PaceValue } from './PaceValue';
import { usePomodoroController } from './usePomodoro';
import { UnassignedStudyTime } from './PomodoroPage';

const icons = {
  lectures: BookOpen,
  exercises: ClipboardList,
  worksheets: FileText,
  tutorials: Users,
  tutorialSheets: Users,
  other: FileText,
};

export function MaterialSummary({
  course,
  t,
  locale,
  update,
  today,
  between,
}: {
  course: Course;
  t: T;
  locale: string;
  update: (course: Course) => boolean | void;
  today: string;
  /** Days for the plan between two days. */
  between?: (from: number, to: number) => number;
}) {
  const { snapshot } = useWorkspaceSnapshot();
  const timer = usePomodoroController();
  const summary = materialSummary(course, snapshot?.documents);
  const progress = materialCompletion(course, snapshot?.documents);
  const observed = observedMaterialSummary(course, snapshot?.documents);
  const paces = materialPaces(course, today, snapshot?.documents, between);
  const [error, setError] = useState('');
  const sources = snapshot?.integration?.courses.find(
    (source) => source.source_id === course.sourceId,
  )?.material_sources;
  return (
    <section className="panel material-summary">
      <div className="section-heading">
        <h2>{t('materialCounts')}</h2>
        <UnassignedStudyTime t={t} />
      </div>
      <dl className="material-count-grid">
        {(
          [
            ...MATERIAL_KINDS,
            ...(summary.other > 0 ? ['other' as const] : []),
          ] satisfies MaterialProgressKind[]
        ).map((kind) => {
          const Icon = icons[kind];
          const label = t(kind === 'other' ? 'materialsOther' : kind);
          const total = kind === 'other' ? summary.other : summary.counts[kind];
          const pending =
            kind !== 'other' &&
            materialCountPending(
              sources,
              kind,
              course.materialPlan?.[kind]?.total,
            );
          return (
            <div key={kind}>
              <dt>
                <span className="material-kind">
                  <Icon size={16} aria-hidden="true" />
                  {label}
                </span>
              </dt>
              <dd title={pending ? t('materialSourceUnknown') : undefined}>
                <details
                  className="material-options"
                  onKeyDown={(event) => {
                    if (event.key === 'Escape') {
                      event.currentTarget.open = false;
                      event.currentTarget.querySelector('summary')?.focus();
                    }
                  }}
                >
                  <summary
                    aria-label={`${t('materialOptions')}: ${label}`}
                    title={t('materialOptions')}
                  >
                    <Ellipsis size={17} aria-hidden="true" />
                  </summary>
                  <div className="material-options-content">
                    <p>
                      {t('weightedWorkload')}:{' '}
                      {paces[kind].completedWeight.toLocaleString(locale, {
                        maximumFractionDigits: 2,
                      })}
                      {' / '}
                      {paces[kind].totalWeight.toLocaleString(locale, {
                        maximumFractionDigits: 2,
                      })}
                    </p>
                    {(course.materialPlan?.[kind]?.total !== undefined ||
                      course.materialPlan?.[kind]?.completed !== undefined) && (
                      <button
                        className="text-button material-reset"
                        onClick={(event) => {
                          update(resetMaterialPlan(course, kind));
                          event.currentTarget
                            .closest('details')
                            ?.removeAttribute('open');
                        }}
                      >
                        {t('useSyncCount')} (
                        {kind === 'other'
                          ? observed.other
                          : observed.counts[kind]}
                        )
                      </button>
                    )}
                    {course.materialPlan?.[kind]?.weight !== undefined && (
                      <button
                        className="text-button material-reset"
                        onClick={(event) => {
                          update(resetMaterialWeight(course, kind));
                          event.currentTarget
                            .closest('details')
                            ?.removeAttribute('open');
                        }}
                      >
                        {t('resetMaterialWeight')}
                      </button>
                    )}
                    {pending && <p>{t('materialSourceUnknown')}</p>}
                  </div>
                </details>
                <CompletedCount
                  id={`total-${course.id}-${kind}`}
                  label={label}
                  value={total}
                  total={10000}
                  minimum={Math.ceil(progress.completed[kind])}
                  totalMode
                  t={t}
                  onChange={(count) => {
                    try {
                      update(
                        setMaterialTotal(
                          course,
                          kind,
                          count,
                          snapshot?.documents,
                        ),
                      );
                      setError('');
                    } catch (error) {
                      setError(errorText(error));
                    }
                  }}
                />
                <CompletedCount
                  key={`${course.id}:${kind}`}
                  id={`completed-${course.id}-${kind}`}
                  label={label}
                  value={progress.completed[kind]}
                  total={total}
                  t={t}
                  onChange={(count) => {
                    try {
                      const next = setMaterialCompleted(
                        course,
                        kind,
                        count,
                        snapshot?.documents,
                      );
                      setError('');
                      if (update(next) === false) return;
                      const completed = materialPlanningStats(
                        next,
                        snapshot?.documents,
                      )[kind];
                      return {
                        units: completed.equivalent - progress.completed[kind],
                        assignedWork:
                          completed.completedWeight -
                          paces[kind].completedWeight,
                      };
                    } catch (error) {
                      setError(errorText(error));
                    }
                  }}
                  onCommit={(measurement) =>
                    void timer?.assignEffort({
                      courseId: course.id,
                      kind,
                      ...measurement,
                    })
                  }
                />
                {progress.partial[kind] > 0 && (
                  <small className="material-partial">
                    {t('materialPartial').replace(
                      '{count}',
                      progress.partial[kind].toLocaleString(locale),
                    )}
                  </small>
                )}
                <MaterialWeightInput
                  id={`weight-${course.id}-${kind}`}
                  label={label}
                  value={paces[kind].unitWeight}
                  t={t}
                  onChange={(weight) =>
                    update(setMaterialWeight(course, kind, weight))
                  }
                />
                {total > 0 &&
                  (paces[kind].days !== null ||
                    paces[kind].totalWeight === 0) && (
                    <div className="material-pace">
                      {paces[kind].totalWeight === 0 ? (
                        <span className="muted">{t('zeroMaterialWeight')}</span>
                      ) : (
                        <PaceValue
                          days={paces[kind].days}
                          t={t}
                          locale={locale}
                        />
                      )}
                    </div>
                  )}
              </dd>
            </div>
          );
        })}
      </dl>
      {error && (
        <p className="alert error" role="alert">
          {error}
        </p>
      )}
      {progress.shared && (
        <p className="muted material-progress-hint">
          {t('materialSharedProgress')}
        </p>
      )}
      {MATERIAL_KINDS.some((kind) =>
        materialCountPending(sources, kind, course.materialPlan?.[kind]?.total),
      ) && <p className="muted">{t('materialSourceUnknown')}</p>}
    </section>
  );
}

function MaterialWeightInput({
  id,
  label,
  value,
  onChange,
  t,
}: {
  id: string;
  label: string;
  value: number;
  onChange: (weight: number) => void;
  t: T;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const invalid =
    draft !== null &&
    draft !== '' &&
    (!Number.isFinite(Number(draft)) ||
      Number(draft) < 0 ||
      Number(draft) > 10000);
  return (
    <div className="material-unit-weight">
      <label htmlFor={id}>{t('weight')}</label>
      <input
        id={id}
        type="number"
        min={0}
        max={10000}
        step="any"
        inputMode="decimal"
        aria-label={`${t('materialUnitWeight')}: ${label}`}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${id}-error` : undefined}
        value={draft ?? value}
        onChange={(event) => {
          const raw = event.target.value;
          setDraft(raw);
          if (
            raw !== '' &&
            event.target.validity.valid &&
            Number.isFinite(Number(raw))
          )
            onChange(Number(raw));
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
      {invalid && (
        <small className="negative" id={`${id}-error`}>
          {t('materialWeightRange')}
        </small>
      )}
    </div>
  );
}

type ProgressMeasurement = Pick<StudyEffortSample, 'units' | 'assignedWork'>;

function CompletedCount({
  id,
  label,
  value,
  total,
  onChange,
  onCommit,
  t,
  minimum = 0,
  totalMode = false,
}: {
  id: string;
  label: string;
  value: number;
  total: number;
  onChange: (count: number) => ProgressMeasurement | void;
  onCommit?: (measurement: ProgressMeasurement) => void;
  t: T;
  minimum?: number;
  totalMode?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef<ProgressMeasurement | null>(null);
  const invalid =
    draft !== null &&
    draft !== '' &&
    (!Number.isFinite(Number(draft)) ||
      (totalMode && !Number.isInteger(Number(draft))) ||
      Number(draft) < minimum ||
      Number(draft) > total);
  return (
    <div className="material-completed">
      <label htmlFor={id}>
        {t(totalMode ? 'materialTotalShort' : 'actual')}
      </label>
      <div className="material-counter">
        <button
          type="button"
          className="secondary icon-button"
          disabled={value <= minimum || total === 0}
          aria-label={`${t(totalMode ? 'materialTotalDecrease' : 'materialDecrease')}: ${label}`}
          onClick={() => {
            setDraft(null);
            onChange(Math.max(minimum, value - 1));
          }}
        >
          <Minus size={15} aria-hidden="true" />
        </button>
        <input
          id={id}
          type="number"
          min={minimum}
          max={total}
          step={totalMode ? 1 : 'any'}
          inputMode={totalMode ? 'numeric' : 'decimal'}
          aria-label={`${t(totalMode ? 'materialExists' : 'materialCompleted')}: ${label}`}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-error` : undefined}
          disabled={total === 0}
          value={draft ?? value}
          onChange={(event) => {
            const raw = event.target.value;
            setDraft(raw);
            if (
              raw !== '' &&
              event.target.validity.valid &&
              Number.isFinite(Number(raw)) &&
              (!totalMode || Number.isInteger(Number(raw)))
            ) {
              const measurement = onChange(Number(raw));
              if (!measurement) return;
              pending.current ??= { units: 0, assignedWork: 0 };
              pending.current.units += measurement.units;
              pending.current.assignedWork += measurement.assignedWork;
            }
          }}
          onBlur={() => {
            if (pending.current) onCommit?.(pending.current);
            pending.current = null;
            setDraft(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
        />
        <button
          type="button"
          className="secondary icon-button"
          disabled={value >= total}
          aria-label={`${t(totalMode ? 'materialTotalIncrease' : 'materialIncrease')}: ${label}`}
          onClick={() => {
            setDraft(null);
            const measurement = onChange(Math.min(total, value + 1));
            if (measurement) onCommit?.(measurement);
          }}
        >
          <Plus size={15} aria-hidden="true" />
        </button>
      </div>
      {invalid && (
        <small className="negative" id={`${id}-error`}>
          {t(totalMode ? 'materialTotalRange' : 'materialCountRange')
            .replace('{max}', String(total))
            .replace('{min}', String(minimum))}
        </small>
      )}
    </div>
  );
}
