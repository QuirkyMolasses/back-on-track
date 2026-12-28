import type { AgentStep } from '../../../packages/domain/src/agent-steps';
import { AgentSteps } from './AgentSteps';
import { AtWork } from './AtWork';
import type { ModelWork } from './chat-models';
import type { Helper } from './subagents';
import { useState } from 'react';
import {
  Pencil,
  Plus,
  RefreshCw,
  Repeat,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  ROUTINE,
  routineSchema,
  type Project,
  type Routine,
} from '../../../packages/domain/src/index';
import { routineMessages, routineRhythm, runRoutine } from './daily-routines';
import { usePrivateVault } from './PrivateVault';
import { errorText, Field, Modal, type T } from './ui';

/**
 * A project's routines: reminders, or websites the browser reads, every day
 * or every few days; results appear on the overview.
 */
export function ProjectRoutines({
  project,
  save,
  today,
  t,
}: {
  project: Project;
  save: (project: Project) => boolean;
  today: string;
  t: T;
}) {
  const vault = usePrivateVault();
  const [editing, setEditing] = useState<Routine | 'new' | 'goal' | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [steps, setSteps] = useState<AgentStep[]>([]);
  const [work, setWork] = useState<ModelWork | null>(null);
  const [helpers, setHelpers] = useState<Helper[]>([]);
  const routines = project.routines ?? [];
  const change = (next: Routine[]) =>
    save({ ...project, routines: next.length ? next : undefined } as Project);

  async function check(routine: Routine) {
    const controller = vault.controller;
    if (!controller) return;
    setChecking(routine.id);
    setStatus(routine.agent ? t('goalWorking') : '');
    try {
      const { run, news } = await runRoutine({
        vault: controller,
        project,
        routine,
        today,
        assistant: vault.assistantKey
          ? { account: controller.account, key: vault.assistantKey }
          : null,
        messages: routineMessages(t),
        onSteps: setSteps,
        onWork: setWork,
        onHelpers: setHelpers,
        signal: new AbortController().signal,
      });
      setStatus(
        t(
          run.goal
            ? 'goalWorked'
            : run.readAt && !news
              ? 'routineCheckedNothing'
              : 'routineChecked',
        ),
      );
    } catch (error) {
      setStatus(errorText(error));
    } finally {
      setChecking(null);
      setSteps([]);
      setWork(null);
      setHelpers([]);
    }
  }

  return (
    <section
      className="project-routines"
      aria-label={`${t('routines')} · ${project.name}`}
    >
      <div className="project-routines-head">
        <h3>
          <Repeat size={15} /> {t('routines')}
        </h3>
        {routines.length < ROUTINE.perProject && (
          <button
            type="button"
            className="secondary"
            onClick={() => setEditing('new')}
          >
            <Plus size={15} /> {t('routineAdd')}
          </button>
        )}
      </div>
      {vault.controller &&
        routines.length < ROUTINE.perProject &&
        !routines.some(({ agent }) => agent) && (
          <div className="project-goal-offer">
            <small>{t('goalOffer')}</small>
            <button
              type="button"
              className="secondary"
              onClick={() => setEditing('goal')}
            >
              <Sparkles size={15} /> {t('goalStart')}
            </button>
          </div>
        )}
      {routines.length > 0 && (
        <ul>
          {routines.map((routine) => (
            <li key={routine.id} className={routine.active ? '' : 'paused'}>
              <span>
                <strong>{routine.title}</strong>
                <small>
                  {' '}
                  · {routineRhythm(routine, t)}
                  {!routine.active && ` · ${t('routinePaused')}`}
                </small>
              </span>
              <div className="project-actions">
                {(routine.agent || routine.urls.length > 0) &&
                  vault.controller && (
                    <button
                      type="button"
                      className="icon-button"
                      disabled={checking !== null}
                      aria-label={`${t(routine.agent ? 'goalWorkNow' : 'routineCheckNow')} · ${routine.title}`}
                      title={t(
                        routine.agent ? 'goalWorkNow' : 'routineCheckNow',
                      )}
                      onClick={() => void check(routine)}
                    >
                      <RefreshCw
                        size={15}
                        className={checking === routine.id ? 'spin' : undefined}
                      />
                    </button>
                  )}
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`${t('routineEdit')} · ${routine.title}`}
                  title={t('routineEdit')}
                  onClick={() => setEditing(routine)}
                >
                  <Pencil size={15} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`${t('routineDelete')} · ${routine.title}`}
                  title={t('routineDelete')}
                  onClick={() =>
                    change(routines.filter(({ id }) => id !== routine.id))
                  }
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {status && (
        <p className="subtle" role="status">
          {status}
        </p>
      )}
      <AgentSteps live steps={steps} t={t} />
      <AtWork work={work} helpers={helpers} t={t} />
      {editing && (
        <RoutineForm
          routine={typeof editing === 'string' ? undefined : editing}
          goal={editing === 'goal'}
          t={t}
          close={() => setEditing(null)}
          submit={(routine) => {
            const saved =
              typeof editing === 'string'
                ? change([...routines, routine])
                : change(
                    routines.map((item) =>
                      item.id === routine.id ? routine : item,
                    ),
                  );
            if (saved) setEditing(null);
            return saved;
          }}
        />
      )}
    </section>
  );
}

function RoutineForm({
  routine,
  goal,
  close,
  submit,
  t,
}: {
  routine?: Routine;
  /** Starts as a routine in which the assistant works on the goal. */
  goal: boolean;
  close: () => void;
  submit: (routine: Routine) => boolean;
  t: T;
}) {
  const [error, setError] = useState('');
  return (
    <Modal title={t(routine ? 'routineEdit' : 'routineAdd')} onClose={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          const result = routineSchema.safeParse({
            id: routine?.id ?? crypto.randomUUID(),
            title: String(data.get('title') ?? ''),
            urls: String(data.get('urls') ?? '')
              .split('\n')
              .map((line) => line.trim())
              .filter(Boolean),
            note: String(data.get('note') ?? ''),
            active: data.get('active') === 'on',
            ...(data.get('agent') === 'on' && { agent: true as const }),
            // Every day is stored as nothing, as before there was a choice.
            ...(data.get('everyDays') !== '1' && {
              everyDays: Number(data.get('everyDays')),
            }),
          });
          if (!result.success) {
            setError(t('routineInvalid'));
            return;
          }
          if (!submit(result.data)) setError(t('routineInvalid'));
        }}
      >
        <Field label={t('title')}>
          <input
            name="title"
            required
            maxLength={300}
            defaultValue={routine?.title ?? (goal ? t('goalTitle') : '')}
          />
        </Field>
        <label className="checkbox-label">
          <input
            type="checkbox"
            name="agent"
            defaultChecked={routine?.agent ?? goal}
            aria-describedby="routine-agent-hint"
          />{' '}
          {t('goalCheckbox')}
        </label>
        <p id="routine-agent-hint" className="subtle">
          {t('goalHint')}
        </p>
        <Field label={t('routineEveryDays')}>
          <input
            name="everyDays"
            type="number"
            inputMode="numeric"
            required
            min={1}
            max={ROUTINE.everyDays}
            defaultValue={routine?.everyDays ?? 1}
          />
        </Field>
        <Field label={t('routineUrls')}>
          <textarea
            name="urls"
            rows={3}
            defaultValue={routine?.urls.join('\n')}
            placeholder="https://"
            aria-describedby="routine-urls-hint"
          />
        </Field>
        <p id="routine-urls-hint" className="subtle">
          {t('routineUrlsHint')}
        </p>
        <Field label={t('routineNote')}>
          <textarea
            name="note"
            rows={3}
            maxLength={ROUTINE.note}
            defaultValue={routine?.note}
            aria-describedby="routine-note-hint"
          />
        </Field>
        <p id="routine-note-hint" className="subtle">
          {t('routineNoteHint')}
        </p>
        <label className="checkbox-label">
          <input
            type="checkbox"
            name="active"
            defaultChecked={routine?.active ?? true}
          />{' '}
          {t('routineActive')}
        </label>
        {error && (
          <p className="alert error" role="alert">
            {error}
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
