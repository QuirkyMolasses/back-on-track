import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  FolderKanban,
  MessageCircle,
  Pencil,
  Plus,
  Trash2,
} from 'lucide-react';
import {
  deliverableSchema,
  hasLinkedFitnessActivity,
  processPaces,
  projectPaces,
  projectProgress,
  projectSchema,
  removeProjectLinks,
  setupFitnessProject,
  type Deliverable,
  type Process,
  type Project,
  type Workspace,
} from '../../../packages/domain/src/index';
import { PaceValue } from './PaceValue';
import { ProcessList } from './ProcessList';
import { ProjectLinks } from './ProjectLinks';
import { ProjectRoutines } from './ProjectRoutines';
import type { useFitness } from './useFitness';
import {
  Field,
  Modal,
  formData,
  formatDate,
  str,
  type Confirm,
  type T,
} from './ui';
import { CourseLearn } from './CourseLearn';
import './projects.css';

type ProjectEditor = Pick<Project, 'name' | 'dates'>;
type DeliverableEditor = Pick<Deliverable, 'title' | 'weight' | 'due'>;
type Dialog =
  | { type: 'project'; projectId?: string }
  | {
      type: 'deliverable' | 'delete';
      projectId: string;
      deliverableId?: string;
    };

export function ProjectsPage({
  workspace,
  fitness,
  save,
  today,
  locale,
  t,
  ready,
  account,
  onSettings,
  confirm,
}: {
  workspace: Workspace;
  fitness: ReturnType<typeof useFitness>;
  save: (workspace: Workspace) => boolean;
  today: string;
  locale: string;
  t: T;
  ready: boolean;
  account?: string;
  onSettings: () => void;
  confirm: Confirm;
}) {
  const projects = workspace.projects ?? [];
  const processes = workspace.processes ?? [];
  const fitnessState = fitness.confirmedState;
  const eligibleStart =
    fitnessState && hasLinkedFitnessActivity(fitnessState)
      ? fitnessState.startedOn
      : null;
  useEffect(() => {
    if (
      ready &&
      !fitness.loading &&
      eligibleStart &&
      !workspace.preferences.fitnessProjectInitialized
    )
      save(setupFitnessProject(workspace, eligibleStart));
  }, [ready, fitness.loading, eligibleStart, workspace, save]);

  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [agentProjectId, setAgentProjectId] = useState<string>();
  const agentProject = projects.find(({ id }) => id === agentProjectId);
  const close = () => setDialog(null);
  const project = projects.find((p) => p.id === dialog?.projectId);
  const deliverableId =
    dialog && dialog.type !== 'project' ? dialog.deliverableId : undefined;
  const deliverable = project?.deliverables.find((d) => d.id === deliverableId);
  const updateProject = (project: Project) =>
    save({
      ...workspace,
      projects: projects.map((p) => (p.id === project.id ? project : p)),
    });
  const updateProcess = (process: Process) =>
    save({
      ...workspace,
      processes: processes.some((p) => p.id === process.id)
        ? processes.map((p) => (p.id === process.id ? process : p))
        : [...processes, process],
    });
  const updateDeliverable = (project: Project, deliverable: Deliverable) =>
    updateProject({
      ...project,
      deliverables: project.deliverables.map((d) =>
        d.id === deliverable.id ? deliverable : d,
      ),
    });
  const percent = new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 1,
  });
  const processPace = processPaces(processes, today, fitness.state);
  const projectPace = projectPaces(projects, today, processPace);
  if (agentProject)
    return (
      <CourseLearn
        key={agentProject.id}
        course={agentProject.id}
        kind="project"
        account={account}
        onSettings={onSettings}
        t={t}
        confirm={confirm}
        title={agentProject.name}
        today={today}
        projects={[agentProject]}
        fullscreen
        actions={
          <button
            type="button"
            className="course-learn-action"
            onClick={() => setAgentProjectId(undefined)}
          >
            <ArrowLeft size={15} />
            {t('projects')}
          </button>
        }
      />
    );
  return (
    <section aria-labelledby="projects-heading">
      <div className="page-heading projects-heading">
        <h1 id="projects-heading">{t('projects')}</h1>
        <button
          className="primary"
          disabled={!ready}
          onClick={() => setDialog({ type: 'project' })}
        >
          <Plus size={16} />
          {t('projectAdd')}
        </button>
      </div>
      {ready && projects.length === 0 && (
        <div className="empty-state projects-empty">
          <FolderKanban size={28} aria-hidden="true" />
          <h2>{t('projectEmpty')}</h2>
        </div>
      )}
      {projects.map((p) => {
        const { actual } = projectProgress(p, today);
        const daysDelta = projectPace.get(p.id) ?? null;
        const progress = percent.format(actual);
        return (
          <article
            className="panel project-card"
            id={`project-${p.id}`}
            key={p.id}
            tabIndex={-1}
            aria-labelledby={`project-title-${p.id}`}
          >
            <header className="project-card-header">
              <div>
                <h2 id={`project-title-${p.id}`}>{p.name}</h2>
                <dl className="project-dates">
                  <div>
                    <dt>{t('projectStart')}</dt>
                    <dd>
                      <time dateTime={p.dates.startDate}>
                        {formatDate(p.dates.startDate, locale)}
                      </time>
                    </dd>
                  </div>
                  <div>
                    <dt
                      className={
                        p.dates.deadline === null ? 'sr-only' : undefined
                      }
                    >
                      {t('projectDeadline')}
                    </dt>
                    <dd>
                      {p.dates.deadline === null ? (
                        t('projectNoDeadline')
                      ) : (
                        <time dateTime={p.dates.deadline}>
                          {formatDate(p.dates.deadline, locale)}
                        </time>
                      )}
                    </dd>
                  </div>
                </dl>
              </div>
              <div className="project-actions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setAgentProjectId(p.id)}
                >
                  <MessageCircle size={16} />
                  {t('agentOpenProject')}
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('projectEdit')}
                  title={t('projectEdit')}
                  onClick={() =>
                    setDialog({ type: 'project', projectId: p.id })
                  }
                >
                  <Pencil size={16} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('projectDelete')}
                  title={t('projectDelete')}
                  onClick={() => setDialog({ type: 'delete', projectId: p.id })}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </header>
            {(p.deliverables.length > 0 || daysDelta !== null) && (
              <div className="project-progress">
                <div className="project-progress-label">
                  {p.deliverables.length > 0 && (
                    <span>
                      {t('progress')} <strong>{progress}</strong>
                    </span>
                  )}
                  {daysDelta !== null && (
                    <PaceValue days={daysDelta} t={t} locale={locale} />
                  )}
                </div>
                {p.deliverables.length > 0 && (
                  <div
                    className="bar-track"
                    role="progressbar"
                    aria-label={t('progress')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={actual * 100}
                    aria-valuetext={progress}
                  >
                    <span style={{ width: `${actual * 100}%` }} />
                  </div>
                )}
              </div>
            )}
            <div className="project-deliverables-heading">
              <h3>{t('deliverables')}</h3>
              <button
                className="secondary small"
                onClick={() =>
                  setDialog({ type: 'deliverable', projectId: p.id })
                }
              >
                <Plus size={15} />
                {t('deliverableAdd')}
              </button>
            </div>
            {p.deliverables.length === 0 ? (
              <p className="project-deliverables-empty">
                {t('deliverableEmpty')}
              </p>
            ) : (
              <ul className="project-deliverables">
                {p.deliverables.map((d) => (
                  <li key={d.id}>
                    <label className="checkbox-label project-deliverable-title">
                      <input
                        type="checkbox"
                        checked={d.completedOn !== null}
                        onChange={(e) =>
                          updateDeliverable(p, {
                            ...d,
                            completedOn: e.currentTarget.checked ? today : null,
                          })
                        }
                      />
                      <span>{d.title}</span>
                    </label>
                    {d.due && (
                      <span
                        className={`project-due${
                          d.completedOn === null && d.due < today
                            ? ' overdue'
                            : ''
                        }`}
                      >
                        {t('deliverableDue')}{' '}
                        {new Date(`${d.due}T12:00:00`).toLocaleDateString(
                          locale,
                          { day: 'numeric', month: 'short' },
                        )}
                      </span>
                    )}
                    <span className="project-weight">
                      {t('weight')}{' '}
                      {d.weight.toLocaleString(locale, {
                        maximumFractionDigits: 6,
                      })}
                    </span>
                    <div className="project-actions">
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`${t('deliverableEdit')} · ${d.title}`}
                        title={t('deliverableEdit')}
                        onClick={() =>
                          setDialog({
                            type: 'deliverable',
                            projectId: p.id,
                            deliverableId: d.id,
                          })
                        }
                      >
                        <Pencil size={15} />
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        aria-label={`${t('deliverableDelete')} · ${d.title}`}
                        title={t('deliverableDelete')}
                        onClick={() =>
                          setDialog({
                            type: 'delete',
                            projectId: p.id,
                            deliverableId: d.id,
                          })
                        }
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <ProjectRoutines
              project={p}
              save={updateProject}
              today={today}
              t={t}
            />
            <ProjectLinks
              project={p}
              projects={projects}
              processes={processes}
              projectPace={projectPace}
              processPace={processPace}
              save={updateProject}
              locale={locale}
              t={t}
            />
          </article>
        );
      })}
      {dialog?.type === 'project' && (!dialog.projectId || project) && (
        <ProjectForm
          project={project}
          today={today}
          t={t}
          close={close}
          submit={(details) => {
            const saved = project
              ? updateProject({ ...project, ...details })
              : save({
                  ...workspace,
                  projects: [
                    ...projects,
                    { id: crypto.randomUUID(), ...details, deliverables: [] },
                  ],
                });
            if (saved) close();
          }}
        />
      )}
      {dialog?.type === 'deliverable' &&
        project &&
        (!deliverableId || deliverable) && (
          <DeliverableForm
            deliverable={deliverable}
            t={t}
            close={close}
            submit={(details) => {
              const saved = deliverable
                ? updateDeliverable(project, {
                    // A cleared due date is removed, not kept.
                    ...Object.fromEntries(
                      Object.entries(deliverable).filter(([k]) => k !== 'due'),
                    ),
                    ...details,
                  } as Deliverable)
                : updateProject({
                    ...project,
                    deliverables: [
                      ...project.deliverables,
                      {
                        id: crypto.randomUUID(),
                        ...details,
                        completedOn: null,
                      },
                    ],
                  });
              if (saved) close();
            }}
          />
        )}
      {dialog?.type === 'delete' &&
        project &&
        (!deliverableId || deliverable) && (
          <Modal
            title={t(deliverable ? 'deliverableDelete' : 'projectDelete')}
            onClose={close}
          >
            <p>
              {t(
                deliverable
                  ? 'deliverableDeleteConfirm'
                  : 'projectDeleteConfirm',
              ).replace('{name}', () => deliverable?.title ?? project.name)}
            </p>
            <div className="button-row">
              <button type="button" className="secondary" onClick={close}>
                {t('cancel')}
              </button>
              <button
                type="button"
                className="secondary danger"
                onClick={() => {
                  const saved = deliverable
                    ? updateProject({
                        ...project,
                        deliverables: project.deliverables.filter(
                          (d) => d.id !== deliverable.id,
                        ),
                      })
                    : save({
                        ...workspace,
                        projects: removeProjectLinks(
                          projects.filter((p) => p.id !== project.id),
                          'project',
                          project.id,
                        ),
                      });
                  if (saved) close();
                }}
              >
                {t('delete')}
              </button>
            </div>
          </Modal>
        )}
      <ProcessList
        processes={processes}
        fitness={fitness}
        paces={processPace}
        save={updateProcess}
        remove={(id) =>
          save({
            ...workspace,
            processes: processes.filter((p) => p.id !== id),
            projects: removeProjectLinks(projects, 'process', id),
          })
        }
        today={today}
        locale={locale}
        t={t}
        ready={ready}
      />
    </section>
  );
}

function ProjectForm({
  project,
  today,
  close,
  submit,
  t,
}: {
  project?: Project;
  today: string;
  close: () => void;
  submit: (details: ProjectEditor) => void;
  t: T;
}) {
  const [deadlineless, setDeadlineless] = useState(
    project?.dates.deadline === null,
  );
  const [error, setError] = useState(false);
  return (
    <Modal title={t(project ? 'projectEdit' : 'projectAdd')} onClose={close}>
      <form
        onSubmit={(event) => {
          const data = formData(event);
          const result = projectSchema
            .pick({ name: true, dates: true })
            .safeParse({
              name: str(data, 'name'),
              dates: {
                startDate: str(data, 'startDate'),
                deadline: deadlineless ? null : str(data, 'deadline'),
              },
            });
          setError(!result.success);
          if (result.success) submit(result.data);
        }}
      >
        <Field label={t('projectName')}>
          <input
            name="name"
            required
            maxLength={300}
            defaultValue={project?.name}
          />
        </Field>
        <label className="checkbox-label project-deadlineless">
          <input
            type="checkbox"
            checked={deadlineless}
            onChange={(e) => setDeadlineless(e.currentTarget.checked)}
          />
          {t('projectNoDeadline')}
        </label>
        <div className="form-grid">
          <Field label={t('projectStart')}>
            <input
              name="startDate"
              type="date"
              required
              min="1900-01-01"
              max="9999-12-31"
              defaultValue={project?.dates.startDate ?? today}
            />
          </Field>
          <div hidden={deadlineless}>
            <Field label={t('projectDeadline')}>
              <input
                name="deadline"
                type="date"
                required
                disabled={deadlineless}
                min="1900-01-01"
                max="9999-12-31"
                defaultValue={project?.dates.deadline ?? ''}
              />
            </Field>
          </div>
        </div>
        {error && (
          <p className="alert error" role="alert">
            {t('projectInvalid')}
          </p>
        )}
        <div className="button-row">
          <button type="submit" className="primary">
            {t('save')}
          </button>
          <button type="button" className="secondary" onClick={close}>
            {t('cancel')}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DeliverableForm({
  deliverable,
  close,
  submit,
  t,
}: {
  deliverable?: Deliverable;
  close: () => void;
  submit: (details: DeliverableEditor) => void;
  t: T;
}) {
  const [error, setError] = useState(false);
  return (
    <Modal
      title={t(deliverable ? 'deliverableEdit' : 'deliverableAdd')}
      onClose={close}
    >
      <form
        onSubmit={(event) => {
          const data = formData(event);
          const due = str(data, 'due');
          const result = deliverableSchema
            .pick({ title: true, weight: true, due: true })
            .safeParse({
              title: str(data, 'title'),
              weight: Number(str(data, 'weight')),
              ...(due && { due }),
            });
          setError(!result.success);
          if (result.success) submit(result.data);
        }}
      >
        <Field label={t('title')}>
          <input
            name="title"
            required
            maxLength={300}
            defaultValue={deliverable?.title}
          />
        </Field>
        <Field label={t('weight')}>
          <input
            name="weight"
            type="number"
            min={0.01}
            max={10000}
            step="any"
            required
            defaultValue={deliverable?.weight ?? 1}
            aria-describedby="project-weight-hint"
          />
        </Field>
        <p id="project-weight-hint">{t('deliverableWeightHint')}</p>
        <Field label={t('deliverableDue')}>
          <input name="due" type="date" defaultValue={deliverable?.due} />
        </Field>
        {error && (
          <p className="alert error" role="alert">
            {t('deliverableInvalid')}
          </p>
        )}
        <div className="button-row">
          <button type="submit" className="primary">
            {t('save')}
          </button>
          <button type="button" className="secondary" onClick={close}>
            {t('cancel')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
