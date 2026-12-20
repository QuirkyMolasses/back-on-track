import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import {
  reconcileMaterialEditorChange,
  materialKind,
  materialUnitWeight,
  setMaterialWeight,
  workload,
  type Category,
  type Course,
} from '../../../packages/domain/src/index';
import { Modal, Field, formData, str, type T, type Confirm } from './ui';
import { useWorkspaceSnapshot } from './useWorkspace';

export function CourseProgressEditor({
  course,
  update,
  t,
  confirm,
}: {
  course: Course;
  update: (course: Course) => void;
  t: T;
  confirm: Confirm;
}) {
  const [modal, setModal] = useState<'category' | null>(null);
  const editorKey = `bot:progress-editor:${course.id}`;
  const [showEditor, setShowEditor] = useState(() => {
    try {
      return sessionStorage.getItem(editorKey) === 'open';
    } catch {
      return false;
    }
  });
  const { snapshot } = useWorkspaceSnapshot();
  const categories = [...course.categories].sort((a, b) => a.order - b.order);
  const updateFromEditor = (next: Course) =>
    update(reconcileMaterialEditorChange(course, next, snapshot?.documents));
  const setCategory = (category: Category) => {
    const next: Course = {
      ...course,
      categories: course.categories.map((c) =>
        c.id === category.id ? category : c,
      ),
      items: course.items.map((item) =>
        item.categoryId === category.id &&
        materialKind(
          course.categories.find((c) => c.id === category.id)!.name,
        ) !== materialKind(category.name) &&
        !item.overrides.includes('categoryId')
          ? { ...item, overrides: [...item.overrides, 'categoryId'] }
          : item,
      ),
    };
    updateFromEditor(next);
  };
  function move(id: string, offset: number) {
    const ordered = [...categories];
    const index = ordered.findIndex((c) => c.id === id);
    const other = ordered[index + offset];
    if (!other) return;
    [ordered[index], ordered[index + offset]] = [other, ordered[index]!];
    update({
      ...course,
      categories: ordered.map((c, i) => ({ ...c, order: i })),
    });
  }
  return (
    <>
      <details
        className="material-progress-editor"
        open={showEditor}
        onToggle={(event) => {
          const open = event.currentTarget.open;
          setShowEditor(open);
          try {
            sessionStorage.setItem(editorKey, open ? 'open' : 'closed');
          } catch {
            /* The editor also works when storage is unavailable. */
          }
        }}
      >
        <summary>{t('editMaterialProgress')}</summary>
        {showEditor && (
          <>
            <section className="panel">
              <div className="section-heading">
                <h2>{t('categories')}</h2>
                <button
                  className="text-button"
                  onClick={() => setModal('category')}
                >
                  <Plus size={16} />
                  {t('addCategory')}
                </button>
              </div>
              <p className="muted material-progress-hint">
                {t('categoryWeightHint')}
              </p>
              {categories.length ? (
                <div className="category-list">
                  {categories.map((cat, index) => {
                    const kind = materialKind(cat.name);
                    const effectiveWeight = kind
                      ? materialUnitWeight(course, kind, snapshot?.documents)
                      : cat.weight;
                    const work = workload(
                      course.items.filter((i) => i.categoryId === cat.id),
                      [{ ...cat, weight: effectiveWeight }],
                    );
                    return (
                      <div className="category-row" key={cat.id}>
                        <span className="category-number">
                          {String(index + 1).padStart(2, '0')}
                        </span>
                        <input
                          className="category-name"
                          aria-label={`${t('category')} ${index + 1}`}
                          key={`${cat.id}:${cat.name}`}
                          defaultValue={cat.name}
                          maxLength={300}
                          onBlur={(e) => {
                            if (e.target.value.trim())
                              setCategory({ ...cat, name: e.target.value });
                            else e.target.value = cat.name;
                          }}
                        />
                        <label className="weight-field">
                          <span>{t('weight')}</span>
                          <input
                            aria-label={`${t('weight')} ${cat.name}`}
                            type="number"
                            min={0}
                            max={10000}
                            step="any"
                            value={effectiveWeight}
                            onChange={(e) => {
                              if (
                                e.target.value !== '' &&
                                e.target.validity.valid
                              ) {
                                const next = {
                                  ...cat,
                                  weight: Number(e.target.value),
                                };
                                if (kind)
                                  updateFromEditor(
                                    setMaterialWeight(
                                      {
                                        ...course,
                                        categories: course.categories.map(
                                          (c) => (c.id === cat.id ? next : c),
                                        ),
                                      },
                                      kind,
                                      next.weight,
                                    ),
                                  );
                                else setCategory(next);
                              }
                            }}
                          />
                        </label>
                        <div className="category-progress">
                          <div className="bar-track">
                            <span
                              style={{ width: `${(work.actual ?? 0) * 100}%` }}
                            />
                          </div>
                          <small>
                            {work.actual === null
                              ? '—'
                              : `${Math.round(work.actual * 100)}%`}
                          </small>
                        </div>
                        <div className="row-actions">
                          <button
                            className="icon-button"
                            disabled={index === 0}
                            aria-label={`${t('moveUp')} ${cat.name}`}
                            onClick={() => move(cat.id, -1)}
                          >
                            <ArrowUp size={14} />
                          </button>
                          <button
                            className="icon-button"
                            disabled={index === categories.length - 1}
                            aria-label={`${t('moveDown')} ${cat.name}`}
                            onClick={() => move(cat.id, 1)}
                          >
                            <ArrowDown size={14} />
                          </button>
                          <button
                            className="icon-button"
                            aria-label={`${t('delete')} ${cat.name}`}
                            onClick={() =>
                              confirm(t('categoryDelete'), () =>
                                updateFromEditor({
                                  ...course,
                                  categories: course.categories.filter(
                                    (c) => c.id !== cat.id,
                                  ),
                                  items: course.items.filter(
                                    (i) => i.categoryId !== cat.id,
                                  ),
                                }),
                              )
                            }
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="muted empty-line">{t('noCategories')}</p>
              )}
            </section>
          </>
        )}
      </details>
      {modal === 'category' && (
        <Modal title={t('addCategory')} onClose={() => setModal(null)}>
          <form
            onSubmit={(e) => {
              const d = formData(e);
              updateFromEditor({
                ...course,
                categories: [
                  ...course.categories,
                  {
                    id: crypto.randomUUID(),
                    name: str(d, 'name').trim(),
                    weight: Number(d.get('weight')),
                    order: categories.length,
                  },
                ],
              });
              setModal(null);
            }}
          >
            <Field label={t('category')}>
              <input name="name" required maxLength={300} autoFocus />
            </Field>
            <Field label={t('weight')}>
              <input
                name="weight"
                type="number"
                min={0}
                max={10000}
                step="any"
                defaultValue={1}
                required
              />
            </Field>
            <div className="modal-actions">
              <button className="primary">{t('save')}</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
