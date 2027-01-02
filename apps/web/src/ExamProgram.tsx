import { useId, useRef, useState, type CSSProperties } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CalendarOff,
  CalendarDays,
  Pencil,
  Plus,
} from 'lucide-react';
import {
  dateSchema,
  examProgram,
  type Course,
} from '../../../packages/domain/src/index';
import { DaysPicker } from './DaysPicker';
import type { useHabits } from './useHabits';
import { colors, formatDate, type T } from './ui';

export function ExamProgram({
  courses,
  today,
  locale,
  t,
  onOpenCourse,
  onUpdateCourse,
  onNewCourse,
  habits,
}: {
  courses: Course[];
  today: string;
  locale: string;
  t: T;
  onOpenCourse: (id: string) => void;
  onUpdateCourse: (course: Course) => void;
  onNewCourse: () => void;
  /** Keeps the free days, beside the buffer of the overview. */
  habits: Pick<
    ReturnType<typeof useHabits>,
    'snapshot' | 'ready' | 'error' | 'change'
  >;
}) {
  const [includePast, setIncludePast] = useState(false);
  // Dates are edited on demand; the page itself stays a simple timeline.
  const [editing, setEditing] = useState(false);
  const [choosingDays, setChoosingDays] = useState(false);
  const [month, setMonth] = useState(today.slice(0, 7) + '-01');
  const freeDays = new Set(habits.snapshot.freeDays);
  const freeAhead = [...freeDays].filter((date) => date >= today).length;
  const examNames = new Map<string, string>();
  for (const { name, examDate } of courses)
    if (examDate)
      examNames.set(
        examDate,
        [examNames.get(examDate), name].filter(Boolean).join(', '),
      );
  const timeline = useRef<HTMLDivElement>(null);
  const program = examProgram(courses, today, includePast);
  const heading = useId();
  const editor = useId();
  const freePanel = useId();
  const number = new Intl.NumberFormat(locale);
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">{t('examPhase')}</div>
          <h1>{t('exams')}</h1>
          <p>{t('examSubtitle')}</p>
        </div>
        <button className="primary" onClick={onNewCourse}>
          <Plus size={17} />
          {t('newCourse')}
        </button>
      </div>
      <div className="exam-summary">
        <div>
          <CalendarDays size={19} />
          <span>
            <strong>{program.upcomingCount}</strong> {t('examUpcoming')}
          </span>
        </div>
        {program.next && (
          <p>
            {t('examNext')}: <strong>{program.next.name}</strong> ·{' '}
            {formatDate(program.next.date, locale)}
          </p>
        )}
      </div>
      <section className="panel exam-program" aria-labelledby={heading}>
        <div className="section-heading">
          <h2 id={heading}>{t('examTimeline')}</h2>
          <div className="button-row">
            {program.pastCount > 0 && (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={includePast}
                  onChange={(event) => setIncludePast(event.target.checked)}
                />
                {t('examShowPast')}
              </label>
            )}
            <button
              type="button"
              className="text-button exam-edit"
              aria-expanded={choosingDays}
              aria-controls={freePanel}
              onClick={() => setChoosingDays(!choosingDays)}
            >
              <CalendarOff size={14} />
              {t('examFreeDays')}
              {freeAhead > 0 && ` (${number.format(freeAhead)})`}
            </button>
            <button
              type="button"
              className="text-button exam-edit"
              aria-expanded={editing}
              aria-controls={editor}
              onClick={() => setEditing(!editing)}
            >
              <Pencil size={14} />
              {t('edit')}
            </button>
          </div>
        </div>
        {program.entries.length > 0 ? (
          <>
            <div
              className="exam-timeline-scroll"
              ref={timeline}
              role="region"
              aria-label={t('examScrollableTimeline')}
              tabIndex={0}
            >
              <ol className="exam-timeline-track">
                {program.entries.map((exam, index) => {
                  const color =
                    colors[
                      Math.max(
                        0,
                        courses.findIndex((course) => course.id === exam.id),
                      ) % colors.length
                    ];
                  const width =
                    exam.gapToNextDays === null
                      ? 216
                      : Math.max(264, Math.min(420, exam.gapToNextDays * 16));
                  return (
                    <li
                      key={exam.id}
                      className={`exam-stop ${exam.daysFromToday < 0 ? 'is-past' : ''} ${exam.daysFromToday === 0 ? 'is-today' : ''}`}
                      style={{ '--exam-color': color, width } as CSSProperties}
                    >
                      {exam.gapToNextDays !== null && (
                        <p className="exam-interval">
                          <span>
                            {number.format(exam.gapToNextDays)}{' '}
                            {t(
                              exam.gapToNextDays === 1 ? 'examDay' : 'examDays',
                            )}
                            <span className="sr-only">
                              {' '}
                              {t('examUntilNext')}
                            </span>
                          </span>
                        </p>
                      )}
                      <button
                        className="exam-event"
                        onClick={() => onOpenCourse(exam.id)}
                      >
                        <time dateTime={exam.date}>
                          {formatDate(exam.date, locale)}
                        </time>
                        <span className="exam-marker" aria-hidden="true" />
                        <strong>{exam.name}</strong>
                        <span className="exam-countdown">
                          {exam.daysFromToday < 0
                            ? t('examPast')
                            : exam.daysFromToday === 0
                              ? t('examToday')
                              : relative.format(exam.daysFromToday, 'day')}
                        </span>
                        {index === 0 && exam.daysFromToday >= 0 && (
                          <span className="sr-only">{t('examNext')}</span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>
            <div className="exam-timeline-footer">
              <p className="subtle">{t('examGapHint')}</p>
              {program.entries.length > 1 && (
                <div className="button-row">
                  <button
                    className="icon-button"
                    aria-label={t('examScrollBack')}
                    onClick={() => timeline.current?.scrollBy({ left: -320 })}
                  >
                    <ArrowLeft size={17} />
                  </button>
                  <button
                    className="icon-button"
                    aria-label={t('examScrollNext')}
                    onClick={() => timeline.current?.scrollBy({ left: 320 })}
                  >
                    <ArrowRight size={17} />
                  </button>
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="exam-empty">
            <CalendarDays size={32} />
            <h3>
              {t(program.pastCount > 0 ? 'examNoUpcoming' : 'examNoDates')}
            </h3>
            <p>{t('examDatesHint')}</p>
          </div>
        )}
      </section>
      {choosingDays && (
        <section className="panel exam-free-days" id={freePanel}>
          <h2>{t('examFreeDays')}</h2>
          <p>{t('examFreeDaysHint')}</p>
          {habits.error && (
            <p className="negative" role="alert">
              {habits.error}
            </p>
          )}
          <div className="exam-free-calendar">
            <DaysPicker
              selected={freeDays}
              month={month}
              onMonth={setMonth}
              today={today}
              locale={locale}
              ready={habits.ready}
              calendarLabel={t('examFreeCalendar')}
              dayLabel={t('examFreeDay')}
              selectedLabel={t('examFree')}
              addLabel={t('examFreeAdd')}
              removeLabel={t('examFreeRemove')}
              marks={examNames}
              t={t}
              onChange={(start, end, free) =>
                void habits.change({ type: 'free', start, end, free })
              }
            />
          </div>
        </section>
      )}
      {editing && (
        <section className="panel exam-dates" id={editor}>
          <div className="section-heading">
            <h2>{t('examDates')}</h2>
            {program.missingCount > 0 && (
              <span className="subtle">
                {program.missingCount} {t('examMissingDates')}
              </span>
            )}
          </div>
          <p>{t('examDatesHint')}</p>
          {courses.length > 0 ? (
            <ul className="exam-date-list">
              {courses.map((course) => (
                <li key={course.id}>
                  <button
                    className="text-button"
                    onClick={() => onOpenCourse(course.id)}
                  >
                    {course.name}
                  </button>
                  <label className="field">
                    <span>{t('examDate')}</span>
                    <input
                      type="date"
                      aria-label={`${t('examDate')}: ${course.name}`}
                      min="1900-01-01"
                      max="9999-12-31"
                      value={course.examDate ?? ''}
                      onChange={(event) => {
                        const value = event.target.value;
                        if (
                          event.target.validity.valid &&
                          (!value || dateSchema.safeParse(value).success)
                        )
                          onUpdateCourse({
                            ...course,
                            examDate: value || null,
                          });
                      }}
                    />
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty-line">{t('examCreateCourse')}</p>
          )}
        </section>
      )}
    </>
  );
}
