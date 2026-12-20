import { useState } from 'react';
import { Link2, Pencil, Unlink2 } from 'lucide-react';
import {
  projectLinkSchema,
  validProjectLinks,
  type Process,
  type Project,
  type ProjectLink,
} from '../../../packages/domain/src/index';
import { PaceValue } from './PaceValue';
import { processName } from './ProcessList';
import { Field, Modal, formData, str, type T } from './ui';

export function ProjectLinks({
  project,
  projects,
  processes,
  projectPace,
  processPace,
  save,
  locale,
  t,
}: {
  project: Project;
  projects: Project[];
  processes: Process[];
  projectPace: ReadonlyMap<string, number | null>;
  processPace: ReadonlyMap<string, number | null>;
  save: (project: Project) => boolean;
  locale: string;
  t: T;
}) {
  const [dialog, setDialog] = useState<ProjectLink | 'new' | null>(null);
  const [invalid, setInvalid] = useState(false);
  const close = () => setDialog(null);
  const links = project.links ?? [];
  const targets = [
    ...projects
      .filter((candidate) => candidate.id !== project.id)
      .map((candidate) => ({
        id: candidate.id,
        name: candidate.name,
        kind: 'project' as const,
      })),
    ...processes.map((candidate) => ({
      id: candidate.id,
      name: processName(candidate, t),
      kind: 'process' as const,
    })),
  ];
  const options =
    dialog === 'new'
      ? targets
          .filter(
            (candidate) => !links.some((link) => link.id === candidate.id),
          )
          .filter(
            ({ id, kind }) =>
              kind === 'process' ||
              validProjectLinks(
                projects.map((candidate) =>
                  candidate.id === project.id
                    ? { ...project, links: [...links, { id, kind, weight: 1 }] }
                    : candidate,
                ),
                processes,
              ),
          )
      : targets;
  const editing =
    dialog && dialog !== 'new'
      ? links.find((link) => link.id === dialog.id)
      : undefined;

  function open(link: ProjectLink | 'new') {
    setInvalid(false);
    setDialog(link);
  }

  return (
    <section className="project-links" aria-label={t('projectLinks')}>
      <div className="project-deliverables-heading">
        {links.length > 0 && <h3>{t('projectLinks')}</h3>}
        {targets.length > 0 && (
          <button
            type="button"
            className="secondary small"
            onClick={() => open('new')}
          >
            <Link2 size={15} /> {t('projectLinkAdd')}
          </button>
        )}
      </div>
      {links.length > 0 && (
        <ul className="project-link-list">
          {links.map((link) => {
            const target = targets.find(
              (candidate) => candidate.id === link.id,
            );
            if (!target) return null;
            const days =
              (link.kind === 'project' ? projectPace : processPace).get(
                link.id,
              ) ?? null;
            return (
              <li key={link.id}>
                <button
                  className="text-button project-link-name"
                  type="button"
                  onClick={() => {
                    document.getElementById(`${link.kind}-${link.id}`)?.focus();
                  }}
                >
                  {target.name}
                </button>
                <span className="project-weight">
                  {t('weight')} {link.weight.toLocaleString(locale)}
                </span>
                {days !== null && (
                  <PaceValue days={days} t={t} locale={locale} />
                )}
                <div className="project-actions">
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`${t('projectLinkEdit')} · ${target.name}`}
                    title={t('projectLinkEdit')}
                    onClick={() => open(link)}
                  >
                    <Pencil size={15} />
                  </button>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`${t('projectLinkRemove')} · ${target.name}`}
                    title={t('projectLinkRemove')}
                    onClick={() =>
                      save({
                        ...project,
                        links: links.filter(
                          (current) => current.id !== link.id,
                        ),
                      })
                    }
                  >
                    <Unlink2 size={15} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {(dialog === 'new' || editing) && (
        <Modal
          title={t(editing ? 'projectLinkEdit' : 'projectLinkAdd')}
          onClose={close}
        >
          <form
            onSubmit={(event) => {
              const data = formData(event);
              const id = editing?.id ?? str(data, 'target');
              const selected = options.find((option) => option.id === id);
              const parsed = projectLinkSchema.safeParse({
                id,
                kind: selected?.kind,
                weight: Number(str(data, 'weight')),
              });
              setInvalid(!parsed.success);
              if (!parsed.success) return;
              const updated = {
                ...project,
                links: editing
                  ? links.map((link) => (link.id === id ? parsed.data : link))
                  : [...links, parsed.data],
              };
              if (save(updated)) close();
            }}
          >
            <Field label={t('projectLinkTarget')}>
              <select
                name="target"
                defaultValue={editing?.id ?? ''}
                required
                disabled={!!editing}
              >
                <option value="" disabled>
                  {t('projectLinkTarget')}
                </option>
                {(['project', 'process'] as const).map((kind) => (
                  <optgroup
                    key={kind}
                    label={t(kind === 'project' ? 'projects' : 'processes')}
                  >
                    {options
                      .filter((target) => target.kind === kind)
                      .map((target) => (
                        <option key={target.id} value={target.id}>
                          {target.name}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </Field>
            <Field label={t('weight')}>
              <input
                name="weight"
                type="number"
                step="any"
                min={0.01}
                max={10000}
                defaultValue={editing?.weight ?? 1}
                required
              />
            </Field>
            {invalid && (
              <p className="alert error" role="alert">
                {t('projectLinkInvalid')}
              </p>
            )}
            <div className="button-row">
              <button
                type="submit"
                className="primary"
                disabled={!options.length}
              >
                {t('save')}
              </button>
              <button type="button" className="secondary" onClick={close}>
                {t('cancel')}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
