import { useState } from 'react';
import type { Course } from '../../../packages/domain/src/index';
import type { T } from './ui';

/** Credit points of one course; empty means "not set". */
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
