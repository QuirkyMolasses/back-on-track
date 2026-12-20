import { ArrowUpRight, BookOpen, Plus } from 'lucide-react';
import {
  examBufferPaces,
  materialSummary,
  materialCountPending,
  MATERIAL_KINDS,
  weightedPace,
  type Course,
  type Workspace,
  type HabitProgram,
} from '../../../packages/domain/src/index';
import { PaceValue } from './PaceValue';
import {
  BufferComparison,
  useBufferScenario,
  scenarioBuffer,
} from './BufferComparison';
import { EctsInput } from './OverallPace';
import { useWorkspaceSnapshot } from './useWorkspace';
import { ProgressBars, ProgressState, formatDate, type T } from './ui';
import { OverviewHabits } from './OverviewHabits';
import type { useHabits } from './useHabits';
import { OverviewFitness } from './OverviewFitness';
import type { useFitness } from './useFitness';

export function Overview({
  workspace,
  today,
  t,
  openCourse,
  onNewCourse,
  updateCourse,
  program,
  programReady = true,
  onProgramChange,
  habits,
  fitness,
}: {
  workspace: Workspace;
  today: string;
  t: T;
  openCourse: (id: string) => void;
  onNewCourse: () => void;
  updateCourse: (course: Course) => void;
  program?: HabitProgram;
  programReady?: boolean;
  onProgramChange?: (program: HabitProgram) => void;
  habits?: ReturnType<typeof useHabits>;
  fitness?: Pick<ReturnType<typeof useFitness>, 'state' | 'error'>;
}) {
  const { snapshot } = useWorkspaceSnapshot();
  const [localScenario, changeLocalScenario] = useBufferScenario(
    'back-on-track:overview-buffer:v1',
  );
  const scenario = program ?? localScenario;
  const changeScenario = onProgramChange ?? changeLocalScenario;
  const pace = examBufferPaces(
    workspace.courses,
    today,
    scenarioBuffer(scenario),
    snapshot?.documents,
  );
  const courses = pace.rows.map(({ course, ...row }) => ({
    ...row,
    course,
    summary: materialSummary(course, snapshot?.documents),
    sources: snapshot?.integration?.courses.find(
      (source) => source.source_id === course.sourceId,
    )?.material_sources,
  }));
  const total = weightedPace(pace.rows);
  return (
    <>
      <div className="page-heading">
        <div>
          <h1>{t('overviewTitle')}</h1>
        </div>
        <button className="primary" onClick={onNewCourse}>
          <Plus size={17} />
          {t('newCourse')}
        </button>
      </div>
      {habits && (
        <OverviewHabits
          snapshot={habits.snapshot}
          today={today}
          behind={total.days !== null && total.days < -1e-9}
          ready={habits.ready}
          error={habits.error}
          onComplete={(habitId) =>
            void habits.change({
              type: 'completion',
              habitId,
              date: today,
              done: true,
            })
          }
          t={t}
        />
      )}
      {fitness && (
        <OverviewFitness
          fitness={fitness}
          locale={workspace.preferences.locale}
          t={t}
        />
      )}
      <section
        className="overview-courses"
        aria-labelledby="your-courses-title"
      >
        <section className="overview-total" aria-label={t('overallPace')}>
          <div>
            <h2>{t('overallPace')}</h2>
            <p className="subtle">
              {t('includedEcts')}:{' '}
              {total.ects.toLocaleString(workspace.preferences.locale)} ECTS ·{' '}
              {total.rows.filter((row) => row.included).length}/{courses.length}{' '}
              {t('yourCourses')}
            </p>
          </div>
          <PaceValue
            days={total.days}
            t={t}
            locale={workspace.preferences.locale}
            large
          />
          {total.incomplete && (
            <p className="subtle overview-incomplete" role="status">
              {t('paceIncomplete')}
            </p>
          )}
        </section>
        <div className="section-heading">
          <h2 id="your-courses-title">
            {t('yourCourses')}{' '}
            <span className="count">{workspace.courses.length}</span>
          </h2>
        </div>
        <BufferComparison
          disabled={!programReady}
          scenario={scenario}
          onChange={changeScenario}
          t={t}
          locale={workspace.preferences.locale}
          firstExamDate={pace.firstExamDate}
        />
        {workspace.courses.length ? (
          <div className="course-list">
            {courses.map(({ course, progress: p, days, summary, sources }) => {
              const materialCount = summary.total;
              return (
                <article
                  className="course-row"
                  key={course.id}
                  aria-labelledby={`course-name-${course.id}`}
                >
                  <div className="course-row-info">
                    <h3 id={`course-name-${course.id}`}>
                      <a
                        href={`#course/${course.id}`}
                        onClick={(event) => {
                          event.preventDefault();
                          openCourse(course.id);
                        }}
                      >
                        {course.name}
                        <ArrowUpRight size={15} />
                      </a>
                    </h3>
                    <p className="course-row-meta">
                      {t(course.mode)} · {materialCount} {t('materials')}
                    </p>
                    <dl className="course-material-counts">
                      {MATERIAL_KINDS.map((kind) => (
                        <div key={kind}>
                          <dt>{t(kind)}</dt>
                          <dd
                            title={
                              materialCountPending(
                                sources,
                                kind,
                                course.materialPlan?.[kind]?.total,
                              )
                                ? t('materialSourceUnknown')
                                : undefined
                            }
                          >
                            {materialCountPending(
                              sources,
                              kind,
                              course.materialPlan?.[kind]?.total,
                            )
                              ? '—'
                              : summary.counts[kind]}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                  <ProgressBars progress={p} t={t} compact />
                  <div className="course-row-pace">
                    {days === null ? (
                      <ProgressState status={p.status} t={t} />
                    ) : (
                      <PaceValue
                        days={days}
                        t={t}
                        locale={workspace.preferences.locale}
                      />
                    )}
                    <p className="subtle">
                      {t('deadline')}:{' '}
                      {formatDate(p.deadline, workspace.preferences.locale)}
                    </p>
                    {course.ects == null && (
                      <small className="muted">{t('missingEcts')}</small>
                    )}
                    {course.ects === 0 && (
                      <small className="muted">{t('zeroEctsExcluded')}</small>
                    )}
                  </div>
                  <EctsInput course={course} update={updateCourse} t={t} />
                </article>
              );
            })}
          </div>
        ) : (
          <div className="empty-state">
            <div className="empty-art">
              <BookOpen size={38} />
              <span>
                <Plus size={18} />
              </span>
            </div>
            <h2>{t('emptyTitle')}</h2>
            <p>{t('emptyText')}</p>
            <button className="primary" onClick={onNewCourse}>
              <Plus size={17} />
              {t('create')}
            </button>
          </div>
        )}
      </section>
    </>
  );
}
