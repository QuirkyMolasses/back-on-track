import { useState } from 'react';
import {
  overallPace,
  type Course,
  type StoredDocument,
} from '../../../packages/domain/src/index';
import type { T } from './ui';
import { PaceValue } from './PaceValue';

export function EctsInput({
  course,
  update,
  t,
}: {
  course: Course;
  update: (course: Course) => void;
  t: T;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const invalid =
    draft !== null &&
    draft !== '' &&
    (!Number.isFinite(Number(draft)) ||
      Number(draft) < 0 ||
      Number(draft) > 60);
  return (
    <label className="ects-editor">
      ECTS
      <input
        type="number"
        min={0}
        max={60}
        step="any"
        inputMode="decimal"
        aria-label={`ECTS: ${course.name}`}
        placeholder="—"
        value={draft ?? course.ects ?? ''}
        aria-invalid={invalid || undefined}
        onChange={(event) => {
          const value = event.target.value;
          setDraft(value);
          if (value === '' || event.target.validity.valid)
            update({ ...course, ects: value === '' ? null : Number(value) });
        }}
        onBlur={() => setDraft(null)}
      />
      {invalid && <small className="negative">{t('ectsRange')}</small>}
    </label>
  );
}

export function OverallPace({
  courses,
  today,
  documents,
  update,
  openCourse,
  t,
  locale,
}: {
  courses: Course[];
  today: string;
  documents?: StoredDocument[];
  update: (course: Course) => void;
  openCourse: (id: string) => void;
  t: T;
  locale: string;
}) {
  const pace = overallPace(courses, today, documents);
  return (
    <section className="panel overall-pace" aria-label={t('overallPace')}>
      <div className="section-heading">
        <h2>{t('overallPace')}</h2>
        <PaceValue days={pace.days} t={t} locale={locale} large />
      </div>
      <p className="muted">{t('overallPaceHint')}</p>
      {pace.incomplete && (
        <p className="alert warning" role="status">
          {t('paceIncomplete')}
        </p>
      )}
      <p className="subtle">
        {t('includedEcts')}: {pace.ects.toLocaleString(locale)} ECTS ·{' '}
        {pace.rows.filter((row) => row.included).length}/{courses.length}{' '}
        {t('yourCourses')}
      </p>
      {courses.length > 0 && (
        <div className="pace-table-wrapper">
          <table className="pace-table">
            <thead>
              <tr>
                <th>{t('name')}</th>
                <th>{t('coursePace')}</th>
                <th>ECTS</th>
              </tr>
            </thead>
            <tbody>
              {pace.rows.map((row) => (
                <tr key={row.course.id}>
                  <td>
                    <a
                      href={`#course/${row.course.id}`}
                      onClick={(event) => {
                        event.preventDefault();
                        openCourse(row.course.id);
                      }}
                    >
                      {row.course.name}
                    </a>
                    {!row.included && (
                      <small className="muted">
                        {row.days === null
                          ? t('paceUnavailable')
                          : (row.course.ects ?? 0) === 0 &&
                              row.course.ects !== undefined &&
                              row.course.ects !== null
                            ? t('zeroEctsExcluded')
                            : t('missingEcts')}
                      </small>
                    )}
                  </td>
                  <td>
                    <PaceValue days={row.days} t={t} locale={locale} />
                  </td>
                  <td>
                    <EctsInput course={row.course} update={update} t={t} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <details>
        <summary>{t('inputs')}</summary>
        <p>{t('paceFormula')}</p>
        <p>{t('overallFormula')}</p>
        <p>{t('paceDatePolicy')}</p>
      </details>
    </section>
  );
}
