import { ArrowRight } from 'lucide-react';
import { createCourse, type Course } from '../../../packages/domain/src/index';
import { Modal, Field, formData, str, nullable, type T } from './ui';

export function NewCourseDialog({
  today,
  t,
  onCreate,
  onClose,
}: {
  today: string;
  t: T;
  onCreate: (course: Course) => void;
  onClose: () => void;
}) {
  return (
    <Modal title={t('create')} onClose={onClose}>
      <form
        onSubmit={(e) => {
          const d = formData(e);
          const course = createCourse(str(d, 'name'), str(d, 'start'));
          course.description = str(d, 'description');
          course.examDate = nullable(d, 'exam');
          course.ects =
            nullable(d, 'ects') === null ? null : Number(d.get('ects'));
          onCreate(course);
        }}
      >
        <Field label={t('name')}>
          <input
            name="name"
            required
            maxLength={300}
            placeholder="z. B. Lineare Algebra"
            autoFocus
          />
        </Field>
        <Field label={t('description')}>
          <textarea name="description" maxLength={3000} rows={2} />
        </Field>
        <div className="form-grid">
          <Field label="ECTS">
            <input
              name="ects"
              type="number"
              min={0}
              max={60}
              step="any"
              placeholder="6"
            />
          </Field>
          <Field label={t('startDate')}>
            <input
              name="start"
              type="date"
              min="1900-01-01"
              max="9999-12-31"
              required
              defaultValue={today}
            />
          </Field>
          <Field label={t('examDate')}>
            <input name="exam" type="date" min="1900-01-01" max="9999-12-31" />
          </Field>
        </div>
        <div className="modal-actions">
          <button type="button" className="secondary" onClick={onClose}>
            {t('cancel')}
          </button>
          <button className="primary">
            {t('create')}
            <ArrowRight size={16} />
          </button>
        </div>
      </form>
    </Modal>
  );
}
