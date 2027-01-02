import { useState } from 'react';
import { BookOpen, ChevronDown, Pencil, Plus } from 'lucide-react';
import {
  examBufferPaces,
  weightedPace,
  habitProgramOptions,
  type Workspace,
  type HabitProgram,
} from '../../../packages/domain/src/index';
import { PaceValue } from './PaceValue';
import {
  BufferComparison,
  useBufferScenario,
  scenarioBuffer,
} from './BufferComparison';
import { DailyAgenda } from './DailyAgenda';
import { Mails } from './Mails';
import { ApplicationOffers } from './ApplicationOffers';
import { AssistantWishes } from './AssistantWishes';
import { RoutineResults } from './RoutineResults';
import { useWorkspaceSnapshot } from './useWorkspace';
import type { T } from './ui';
import { OverviewHabits } from './OverviewHabits';
import type { useHabits } from './useHabits';
import { OverviewFitness, OverviewTile } from './OverviewFitness';
import type { useFitness } from './useFitness';

export function Overview({
  workspace,
  today,
  t,
  openCourse,
  onNewCourse,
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
  program?: HabitProgram;
  programReady?: boolean;
  onProgramChange?: (program: HabitProgram) => void;
  habits?: ReturnType<typeof useHabits>;
  fitness?: Pick<ReturnType<typeof useFitness>, 'state' | 'error'>;
}) {
  const { snapshot } = useWorkspaceSnapshot();
  const [localScenario, changeLocalScenario] = useBufferScenario(
    'back-on-track:overview-buffer:v1',
    habitProgramOptions,
  );
  const scenario = program ?? localScenario;
  const changeScenario = onProgramChange ?? changeLocalScenario;
  const pace = examBufferPaces(
    workspace.courses,
    today,
    scenarioBuffer(scenario, habits?.snapshot.freeDays),
    snapshot?.documents,
  );
  const total = weightedPace(pace.rows);
  const [editing, setEditing] = useState(false);
  const [picking, setPicking] = useState(false);
  const locale = workspace.preferences.locale;
  return (
    <div className="overview">
      <div className="page-heading">
        <div>
          <h1>{t('overviewTitle')}</h1>
        </div>
        <button className="primary" onClick={onNewCourse}>
          <Plus size={17} />
          <span className="button-label">{t('newCourse')}</span>
        </button>
      </div>
      <DailyAgenda
        projects={workspace.projects ?? []}
        today={today}
        locale={workspace.preferences.locale}
        t={t}
      />
      <Mails t={t} />
      <ApplicationOffers today={today} t={t} />
      <RoutineResults locale={workspace.preferences.locale} t={t} />
      <AssistantWishes t={t} />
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
      {workspace.courses.length ? (
        <div className="overview-tiles">
          <OverviewTile
            className="overview-total"
            icon={<BookOpen size={18} />}
            title={
              <button
                type="button"
                className="overview-tile-menu"
                aria-expanded={picking}
                onClick={() => setPicking(!picking)}
              >
                {t('courses')}
                <ChevronDown size={15} aria-hidden="true" />
              </button>
            }
            label={t('overallPace')}
            value={<PaceValue days={total.days} t={t} locale={locale} large />}
            detail={
              <>
                {t('includedEcts')}: {total.ects.toLocaleString(locale)} ECTS ·{' '}
                {total.rows.filter((row) => row.included).length}/
                {workspace.courses.length} {t('yourCourses')}
                {total.incomplete && (
                  <span className="overview-incomplete" role="status">
                    {t('paceIncomplete')}
                  </span>
                )}
              </>
            }
            action={
              <button
                type="button"
                className="text-button overview-edit"
                aria-expanded={editing}
                onClick={() => setEditing(!editing)}
              >
                <Pencil size={14} />
                {t('edit')}
              </button>
            }
          >
            {picking && (
              <ul className="overview-course-links">
                {workspace.courses.map((course) => (
                  <li key={course.id}>
                    <a
                      href={`#course/${course.id}`}
                      onClick={(event) => {
                        event.preventDefault();
                        openCourse(course.id);
                      }}
                    >
                      {course.name}
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {editing && (
              <BufferComparison
                options={habitProgramOptions}
                disabled={!programReady}
                scenario={scenario}
                onChange={changeScenario}
                t={t}
                locale={locale}
                firstExamDate={pace.firstExamDate}
              />
            )}
          </OverviewTile>
          {fitness && (
            <OverviewFitness fitness={fitness} locale={locale} t={t} />
          )}
        </div>
      ) : (
        <>
          {fitness && (
            <div className="overview-tiles">
              <OverviewFitness fitness={fitness} locale={locale} t={t} />
            </div>
          )}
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
        </>
      )}
    </div>
  );
}
