import { MaterialSummary } from './MaterialSummary';
import { CourseProgressEditor } from './CourseProgressEditor';
import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  Info,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import {
  calendarDays,
  coursePace,
  dayNumber,
  courseSchema,
  dateSchema,
  type Course,
} from '../../../packages/domain/src/index';
import {
  Modal,
  Field,
  ProgressBars,
  ProgressState,
  formData,
  str,
  nullable,
  formatDate,
  type T,
  type Confirm,
} from './ui';
import { useWorkspaceSnapshot } from './useWorkspace';
import { EctsInput } from './EctsInput';
import { PaceValue } from './PaceValue';
import { CourseLearn } from './CourseLearn';
export function CourseDetail({
  course,
  account,
  onSettings,
  update,
  today,
  t,
  locale,
  confirm,
  freeDays,
  onBack,
  onDelete,
}: {
  course: Course;
  account?: string;
  onSettings: () => void;
  update: (c: Course) => boolean | void;
  today: string;
  t: T;
  locale: string;
  confirm: Confirm;
  freeDays?: string[];
  onBack: () => void;
  onDelete: () => void;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  // A course opens with its Info; only a reload keeps the chat that was open.
  const viewKey = `bot:course-view:${course.id}`;
  const [view, setView] = useState<'info' | 'learn'>(() =>
    account && sessionStorage.getItem(viewKey) === 'learn' ? 'learn' : 'info',
  );
  const [learnOpened, setLearnOpened] = useState(view === 'learn');
  useEffect(() => {
    try {
      sessionStorage.setItem(viewKey, view);
    } catch {
      // Storage may be unavailable (private mode); the view still switches.
    }
    // Leaving the course forgets it; a reload does not come by here.
    return () => {
      try {
        sessionStorage.removeItem(viewKey);
      } catch {
        // See above.
      }
    };
  }, [viewKey, view]);
  return (
    <>
      {/* Learn fills the page with its own Info/Back controls; the page
          heading and view tabs belong to the Info view. */}
      {view === 'info' && (
        <>
          <button className="back-link" onClick={onBack}>
            <ArrowLeft size={15} />
            {t('back')}
          </button>
          <div className="page-heading course-heading">
            <div>
              <div className="eyebrow">{t(course.mode)}</div>
              <h1>{course.name}</h1>
              <p>{course.description}</p>
            </div>
            <div className="button-row">
              <button
                className="secondary"
                onClick={() => setSettingsOpen(true)}
              >
                <Settings size={16} />
                {t('settings')}
              </button>
              <button
                className="icon-button danger-text"
                onClick={onDelete}
                aria-label={t('delete')}
              >
                <Trash2 size={17} />
              </button>
            </div>
          </div>
          <div
            className="segmented course-view-tabs"
            role="group"
            aria-label={t('courseView')}
          >
            <button type="button" aria-pressed="true" className="selected">
              {t('courseInfo')}
            </button>
            <button
              type="button"
              aria-pressed="false"
              onClick={() => {
                setLearnOpened(true);
                setView('learn');
              }}
            >
              {t('courseLearn')}
            </button>
          </div>
          <CourseInfo
            course={course}
            update={update}
            today={today}
            t={t}
            locale={locale}
            confirm={confirm}
            freeDays={freeDays}
          />
        </>
      )}
      {learnOpened && (
        <div hidden={view !== 'learn'}>
          <CourseLearn
            course={course.id}
            account={account}
            onSettings={onSettings}
            t={t}
            confirm={confirm}
            title={course.name}
            today={today}
            fullscreen={view === 'learn'}
            actions={
              <>
                <button
                  type="button"
                  className="course-learn-action"
                  onClick={() => setView('info')}
                >
                  <Info size={15} />
                  {t('courseInfo')}
                </button>
                <button
                  type="button"
                  className="course-learn-icon"
                  onClick={onBack}
                  aria-label={t('back')}
                  title={t('back')}
                >
                  <X size={18} />
                </button>
              </>
            }
          />
        </div>
      )}
      {settingsOpen && (
        <Modal title={t('settings')} onClose={() => setSettingsOpen(false)}>
          <form
            onSubmit={(e) => {
              const d = formData(e);
              update(
                courseSchema.parse({
                  ...course,
                  name: str(d, 'name'),
                  description: str(d, 'description'),
                  startDate: str(d, 'start'),
                  examDate: nullable(d, 'exam'),
                  bufferDays: Number(d.get('buffer')),
                  followUpDays: d.has('follow')
                    ? Number(d.get('follow'))
                    : course.followUpDays,
                }),
              );
              setSettingsOpen(false);
            }}
          >
            <Field label={t('name')}>
              <input
                name="name"
                required
                defaultValue={course.name}
                maxLength={300}
              />
            </Field>
            <Field label={t('description')}>
              <textarea
                name="description"
                defaultValue={course.description}
                maxLength={3000}
              />
            </Field>
            <div className="form-grid">
              <Field label={t('startDate')}>
                <input
                  name="start"
                  type="date"
                  min="1900-01-01"
                  max="9999-12-31"
                  required
                  defaultValue={course.startDate}
                />
              </Field>
              <Field label={t('examDate')}>
                <input
                  name="exam"
                  type="date"
                  min="1900-01-01"
                  max="9999-12-31"
                  defaultValue={course.examDate ?? ''}
                />
              </Field>
              <Field label={t('buffer')}>
                <input
                  name="buffer"
                  type="number"
                  required
                  min={0}
                  max={730}
                  defaultValue={course.bufferDays}
                />
              </Field>
              {course.mode === 'track' &&
                !course.materialPlan?.trackDeadline && (
                  <Field label={t('followUp')}>
                    <input
                      name="follow"
                      type="number"
                      required
                      min={0}
                      max={730}
                      defaultValue={course.followUpDays}
                    />
                  </Field>
                )}
            </div>
            <div className="modal-actions">
              <button className="primary">{t('save')}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}

function CourseInfo({
  course,
  update,
  today,
  t,
  locale,
  confirm,
  freeDays,
}: {
  course: Course;
  update: (c: Course) => boolean | void;
  today: string;
  t: T;
  locale: string;
  confirm: Confirm;
  freeDays?: string[];
}) {
  const { snapshot } = useWorkspaceSnapshot();
  const between = calendarDays(freeDays);
  const { progress: p, days } = coursePace(
    course,
    today,
    snapshot?.documents,
    between,
  );
  /** Free days that were taken out between the start and another day. */
  const freeUntil = (date: string) => {
    const from = dayNumber(course.startDate),
      to = dayNumber(date);
    return to - from - between(from, to);
  };
  const planFree = p.deadline ? freeUntil(p.deadline) : 0;
  const elapsedFree = freeUntil(today);
  return (
    <>
      <EctsInput course={course} update={update} t={t} />
      <MaterialSummary
        course={course}
        t={t}
        locale={locale}
        update={update}
        today={today}
        between={between}
      />
      <section className="panel course-notes">
        <label htmlFor={`course-notes-${course.id}`}>{t('courseNotes')}</label>
        <textarea
          id={`course-notes-${course.id}`}
          rows={3}
          maxLength={3000}
          placeholder={t('courseNotesPlaceholder')}
          aria-describedby={`course-notes-hint-${course.id}`}
          value={course.notes ?? ''}
          onChange={(event) =>
            update({ ...course, notes: event.currentTarget.value })
          }
        />
        <small id={`course-notes-hint-${course.id}`}>
          {t('courseNotesHint')}
        </small>
      </section>
      <div className="detail-summary">
        <section className="panel pace-panel">
          <span className="eyebrow">{t('progress')}</span>
          {days === null ? (
            <ProgressState status={p.status} t={t} />
          ) : (
            <PaceValue days={days} t={t} locale={locale} large />
          )}
          <ProgressBars progress={p} t={t} />
          {p.status === 'overdue' && (
            <p className="negative">
              {p.overdueDays} {t('days')} {t('overdue').toLowerCase()}.{' '}
              {t('overdueHint')}
            </p>
          )}
          {p.status === 'scheduled' && <p>{t('beforeHint')}</p>}
          {p.warnings.length > 0 && (
            <div className="alert warning">{t('missingUploads')}</div>
          )}
        </section>
        <section className="panel plan-panel">
          <div className="section-heading">
            <h2>{t('plan')}</h2>
            <CalendarDays size={20} />
          </div>
          <div className="segmented" aria-label={t('plan')}>
            {(['exam', 'track'] as const).map((mode) => (
              <button
                key={mode}
                aria-pressed={course.mode === mode}
                className={course.mode === mode ? 'selected' : ''}
                onClick={() => update({ ...course, mode })}
              >
                {t(mode)}
              </button>
            ))}
          </div>
          <dl className="calculation-inputs">
            <div>
              <dt>{t('startDate')}</dt>
              <dd>{formatDate(course.startDate, locale)}</dd>
            </div>
            <div>
              <dt>{t('deadline')}</dt>
              <dd>
                {course.mode === 'track' ? (
                  <TrackDeadlineInput
                    course={course}
                    update={update}
                    t={t}
                    locale={locale}
                    deadline={p.deadline}
                  />
                ) : (
                  formatDate(p.deadline, locale)
                )}
              </dd>
            </div>
            <div>
              <dt>{t('duration')}</dt>
              <dd>
                {p.duration ?? '—'} {t('days')}
              </dd>
            </div>
            {planFree > 0 && (
              <div>
                <dt>{t('examFreeDays')}</dt>
                <dd>{planFree}</dd>
              </div>
            )}
            <div>
              <dt>{t('totalWeight')}</dt>
              <dd>
                {p.completedWeight.toLocaleString(locale, {
                  maximumFractionDigits: 2,
                })}{' '}
                /{' '}
                {p.totalWeight.toLocaleString(locale, {
                  maximumFractionDigits: 2,
                })}
              </dd>
            </div>
            {(course.mode === 'exam' ||
              !course.materialPlan?.trackDeadline) && (
              <div>
                <dt>{course.mode === 'exam' ? t('buffer') : t('followUp')}</dt>
                <dd>
                  {course.mode === 'exam'
                    ? course.bufferDays
                    : course.followUpDays}
                </dd>
              </div>
            )}
          </dl>
          <details>
            <summary>{t('inputs')}</summary>
            <p className="formula">
              {t('actual')} = Σ({t('weight')} × {t('progress')}) / Σ(
              {t('weight')})<br />
              {t('expected')} = clamp(({today} − {course.startDate}
              {elapsedFree > 0 && ` − ${elapsedFree}`}) / {p.duration ?? '?'},
              0, 1)
              <br />Δ {t('days')} = ({t('actual')} − {t('expected')}) ×{' '}
              {p.duration ?? '?'}
            </p>
            <small>{t('datePolicy')}</small>
          </details>
        </section>
      </div>
      <CourseProgressEditor
        course={course}
        update={update}
        t={t}
        confirm={confirm}
      />
    </>
  );
}

function TrackDeadlineInput({
  course,
  update,
  t,
  locale,
  deadline,
}: {
  course: Course;
  update: (course: Course) => void;
  t: T;
  locale: string;
  deadline: string | null;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? course.materialPlan?.trackDeadline ?? '';
  const invalid =
    value !== '' &&
    (!dateSchema.safeParse(value).success || value <= course.startDate);
  const id = `track-deadline-${course.id}`;
  return (
    <div className="track-deadline-input">
      <input
        id={id}
        aria-label={t('deadline')}
        aria-describedby={`${id}-hint${invalid ? ` ${id}-error` : ''}`}
        aria-invalid={invalid || undefined}
        type="date"
        min={course.startDate}
        max="9999-12-31"
        value={value}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setDraft(next);
          if (
            !event.currentTarget.validity.badInput &&
            (next === '' ||
              (dateSchema.safeParse(next).success && next > course.startDate))
          )
            update(
              courseSchema.parse({
                ...course,
                materialPlan: {
                  ...course.materialPlan,
                  trackDeadline: next || null,
                },
              }),
            );
        }}
        onBlur={() => setDraft(null)}
      />
      <small id={`${id}-hint`}>
        {course.materialPlan?.trackDeadline
          ? t('trackDeadlineManualHint')
          : deadline
            ? `${t('trackDeadlineAutomatic')}: ${formatDate(deadline, locale)}. ${t('trackDeadlineHint')}`
            : t('trackDeadlineHint')}
      </small>
      {invalid && (
        <small className="negative" id={`${id}-error`}>
          {t('trackDeadlineRange')}
        </small>
      )}
    </div>
  );
}
