import { useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import {
  addDays,
  fitnessChannelEntries,
  fitnessDate,
  manualProcessProgress,
  manualProcessSchema,
  processAmountSchema,
  dateSchema,
  type FitnessAction,
  type ManualProcess,
  type Process,
} from '../../../packages/domain/src/index';
import type { useFitness } from './useFitness';
import { PaceValue } from './PaceValue';
import { Field, Modal, formData, formatDate, str, type T } from './ui';

type FitnessStore = ReturnType<typeof useFitness>;

export function processName(process: Process, t: T) {
  if (process.kind === 'manual') return process.name;
  if (process.channel === 'core') return t('processAbs');
  return t(
    process.channel === 'aerobic' ? 'fitnessAerobic' : 'fitnessGroup_shoulders',
  );
}

export function ProcessList({
  processes,
  fitness,
  paces,
  save,
  remove,
  today,
  locale,
  t,
  ready,
}: {
  processes: Process[];
  fitness: FitnessStore;
  paces: ReadonlyMap<string, number | null>;
  save: (process: Process) => boolean;
  remove: (id: string) => boolean;
  today: string;
  locale: string;
  t: T;
  ready: boolean;
}) {
  const [dialog, setDialog] = useState<{
    type: 'edit' | 'log' | 'delete';
    id?: string;
  } | null>(null);
  const close = () => setDialog(null);
  const active = processes.find((p) => p.id === dialog?.id);
  return (
    <section className="process-list" aria-labelledby="process-list-title">
      <div className="page-heading">
        <h2 id="process-list-title">{t('processes')}</h2>
        <button
          type="button"
          className="secondary"
          disabled={!ready}
          onClick={() => setDialog({ type: 'edit' })}
        >
          <Plus size={16} /> {t('processAdd')}
        </button>
      </div>
      {ready && processes.length === 0 && (
        <p className="empty-state">{t('processEmpty')}</p>
      )}
      {processes.some((p) => p.kind === 'fitness') && fitness.pending > 0 && (
        <p role="status">{t('fitnessSaving')}</p>
      )}
      {processes.some((p) => p.kind === 'fitness') && fitness.error && (
        <p className="alert error" role="alert">
          {fitness.error}
        </p>
      )}
      {processes.map((process) => {
        const name = processName(process, t);
        const days = paces.get(process.id) ?? null;
        const state = fitness.state;
        const target =
          process.kind === 'manual'
            ? manualProcessProgress(process, today).weeklyTarget
            : process.channel === 'aerobic'
              ? state?.targets.aerobicWeekly
              : 2;
        const unit =
          process.kind === 'manual'
            ? process.unit
            : t(
                process.channel === 'aerobic'
                  ? 'processMinutes'
                  : 'processSessions',
              );
        const paused =
          process.kind === 'fitness' &&
          process.channel !== 'aerobic' &&
          state &&
          !state.targets.muscles[process.channel].enabled;
        return (
          <article
            className="panel process-card"
            id={`process-${process.id}`}
            key={process.id}
            tabIndex={-1}
            aria-labelledby={`process-title-${process.id}`}
          >
            <div className="project-card-header">
              <div>
                <h3 id={`process-title-${process.id}`}>{name}</h3>
                <p className="project-dates">
                  {target !== undefined && !paused && (
                    <span>
                      {target.toLocaleString(locale)} {unit}{' '}
                      {t('processPerWeek')}
                    </span>
                  )}
                  {process.kind === 'fitness' && (
                    <a href="#fitness">
                      {t(paused ? 'processPaused' : 'processFitness')}
                    </a>
                  )}
                </p>
              </div>
              <div className="project-actions">
                {process.kind === 'manual' && (
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={t('processEdit')}
                    title={t('processEdit')}
                    onClick={() => setDialog({ type: 'edit', id: process.id })}
                  >
                    <Pencil size={16} />
                  </button>
                )}
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('processDelete')}
                  title={t('processDelete')}
                  onClick={() => setDialog({ type: 'delete', id: process.id })}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </div>
            <div className="project-deliverables-heading process-card-footer">
              {days !== null && <PaceValue days={days} t={t} locale={locale} />}
              <button
                type="button"
                className="secondary small"
                disabled={
                  !ready ||
                  (process.kind === 'fitness' && !state) ||
                  (process.kind === 'manual' && today < process.startDate)
                }
                onClick={() => setDialog({ type: 'log', id: process.id })}
              >
                {t(paused ? 'processHistory' : 'processLog')}
              </button>
            </div>
          </article>
        );
      })}
      {dialog?.type === 'edit' && (!dialog.id || active?.kind === 'manual') && (
        <ProcessForm
          process={active?.kind === 'manual' ? active : undefined}
          today={today}
          save={save}
          t={t}
          close={close}
        />
      )}
      {dialog?.type === 'log' && active && (
        <ProcessLog
          process={active}
          today={today}
          locale={locale}
          fitness={fitness}
          save={save}
          t={t}
          close={close}
        />
      )}
      {dialog?.type === 'delete' && active && (
        <Modal title={t('processDelete')} onClose={close}>
          <p>
            {t('processDeleteConfirm').replace('{name}', () =>
              processName(active, t),
            )}
          </p>
          <div className="button-row">
            <button type="button" className="secondary" onClick={close}>
              {t('cancel')}
            </button>
            <button
              type="button"
              className="secondary danger"
              onClick={() => {
                if (remove(active.id)) close();
              }}
            >
              {t('delete')}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function ProcessForm({
  process,
  today,
  save,
  t,
  close,
}: {
  process?: ManualProcess;
  today: string;
  save: (process: Process) => boolean;
  t: T;
  close: () => void;
}) {
  const [invalid, setInvalid] = useState(false);
  const tomorrow = addDays(today, 1);
  const currentTarget = process
    ? (process.targets[tomorrow] ??
      manualProcessProgress(process, today).weeklyTarget)
    : undefined;
  return (
    <Modal title={t(process ? 'processEdit' : 'processAdd')} onClose={close}>
      <form
        onSubmit={(event) => {
          const data = formData(event);
          const target = Number(str(data, 'target'));
          const details = { name: str(data, 'name'), unit: str(data, 'unit') };
          const proposal = process
            ? { ...process, ...details }
            : {
                ...details,
                id: crypto.randomUUID(),
                kind: 'manual' as const,
                startDate: str(data, 'startDate'),
                initialTarget: target,
                targets: {},
                entries: {},
              };
          if (process && target !== currentTarget) {
            if (tomorrow <= process.startDate) proposal.initialTarget = target;
            else proposal.targets = { ...proposal.targets, [tomorrow]: target };
          }
          const parsed = manualProcessSchema.safeParse(proposal);
          setInvalid(!parsed.success);
          if (parsed.success && save(parsed.data)) close();
        }}
      >
        <Field label={t('processName')}>
          <input
            name="name"
            required
            maxLength={300}
            defaultValue={process?.name}
          />
        </Field>
        {!process && (
          <Field label={t('projectStart')}>
            <input
              name="startDate"
              type="date"
              required
              min="1900-01-01"
              max="9999-12-31"
              defaultValue={today}
            />
          </Field>
        )}
        <div className="form-grid">
          <Field label={t('processUnit')}>
            <input
              name="unit"
              required
              maxLength={40}
              defaultValue={process?.unit}
            />
          </Field>
          <Field label={t('processWeeklyTarget')}>
            <input
              name="target"
              type="number"
              step="any"
              min={0.01}
              max={1_000_000}
              required
              defaultValue={currentTarget}
            />
          </Field>
        </div>
        {process && <p>{t('processTargetTomorrow')}</p>}
        {invalid && (
          <p role="alert" className="alert error">
            {t('processInvalid')}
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

function ProcessLog({
  process,
  today,
  locale,
  fitness,
  save,
  t,
  close,
}: {
  process: Process;
  today: string;
  locale: string;
  fitness: FitnessStore;
  save: (process: Process) => boolean;
  t: T;
  close: () => void;
}) {
  const state = fitness.state;
  const channel = process.kind === 'fitness' ? process.channel : null;
  const through = channel && state ? fitnessDate(state.timeZone) : today;
  const [date, setDate] = useState(through);
  const start =
    process.kind === 'manual' ? process.startDate : state?.startedOn;
  const entries =
    process.kind === 'manual'
      ? process.entries
      : state && channel
        ? fitnessChannelEntries(state, channel)
        : {};
  const muscle = channel === 'core' || channel === 'shoulders' ? channel : null;
  const paused = muscle && state && !state.targets.muscles[muscle].enabled;
  const sessionId = muscle
    ? state?.activities.find((entry) => entry.date === date)?.muscles[muscle]
        ?.id
    : undefined;

  async function submit(amount: number) {
    if (
      !start ||
      !dateSchema.safeParse(date).success ||
      date < start ||
      date > through
    )
      return false;
    if (process.kind === 'manual') {
      const updated = { ...entries };
      if (amount === 0) delete updated[date];
      else updated[date] = amount;
      return save({ ...process, entries: updated });
    }
    if (!state || paused) return false;
    const action: FitnessAction = muscle
      ? {
          type: 'muscle',
          group: muscle,
          date,
          done: amount > 0,
          configId: state.configId,
          ...(sessionId ? { sessionId } : {}),
        }
      : {
          type: 'aerobic',
          date,
          minutes: amount,
          previous: entries[date] ?? 0,
        };
    return new Promise<boolean>((resolve) => {
      void fitness
        .change(action, () => resolve(true))
        .then((result) => resolve(!!result));
    });
  }
  return (
    <Modal title={processName(process, t)} onClose={close}>
      {start && !paused && (
        <>
          <Field label={t('processDate')}>
            <input
              type="date"
              min={start}
              max={through}
              required
              value={date}
              onChange={(event) => setDate(event.currentTarget.value)}
            />
          </Field>
          <ProcessLogEntry
            key={date}
            value={entries[date] ?? 0}
            sessionId={sessionId}
            check={!!muscle}
            validDate={date >= start && date <= through}
            submit={submit}
            close={close}
            t={t}
          />
        </>
      )}
      {paused && <p>{t('processPaused')}</p>}
      {channel && fitness.error && (
        <p className="alert error" role="alert">
          {fitness.error}
        </p>
      )}
      {channel && fitness.pending > 0 && (
        <p role="status">{t('fitnessSaving')}</p>
      )}
      <details className="process-history" open>
        <summary>{t('processHistory')}</summary>
        {Object.keys(entries).length ? (
          <ul>
            {Object.entries(entries)
              .sort(([a], [b]) => b.localeCompare(a))
              .map(([day, amount]) => (
                <li key={day}>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => setDate(day)}
                  >
                    {formatDate(day, locale)}
                  </button>
                  <span>
                    {amount.toLocaleString(locale)}{' '}
                    {process.kind === 'manual'
                      ? process.unit
                      : t('processMinutes')}
                  </span>
                </li>
              ))}
          </ul>
        ) : (
          <p>{t('processHistoryEmpty')}</p>
        )}
      </details>
    </Modal>
  );
}

function ProcessLogEntry({
  value,
  sessionId,
  check,
  validDate,
  submit,
  close,
  t,
}: {
  value: number;
  sessionId?: string;
  check: boolean;
  validDate: boolean;
  submit: (amount: number) => Promise<boolean>;
  close: () => void;
  t: T;
}) {
  const [initial] = useState({ value, sessionId });
  const [invalid, setInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  const changed = initial.value !== value || initial.sessionId !== sessionId;
  return (
    <form
      onSubmit={(event) => {
        const data = formData(event);
        const amount = check
          ? Number(data.has('done'))
          : Number(str(data, 'amount'));
        if (
          !processAmountSchema.safeParse(amount).success ||
          !validDate ||
          changed
        ) {
          setInvalid(true);
          return;
        }
        if (amount === (check ? Number(value > 0) : value)) {
          close();
          return;
        }
        setSaving(true);
        void submit(amount).then((saved) => {
          if (saved) close();
          else setSaving(false);
        });
      }}
    >
      {check ? (
        <label className="checkbox-label process-log-check">
          <input
            name="done"
            type="checkbox"
            defaultChecked={initial.value > 0}
          />{' '}
          {t('done')}
        </label>
      ) : (
        <Field label={t('processAmount')}>
          <input
            name="amount"
            type="number"
            min={0}
            max={1_000_000}
            step="any"
            required
            defaultValue={initial.value}
          />
        </Field>
      )}
      {(invalid || changed) && (
        <p role="alert" className="alert error">
          {t(changed ? 'processLogConflict' : 'processLogInvalid')}
        </p>
      )}
      <div className="button-row">
        <button
          type="submit"
          className="primary"
          disabled={saving || !validDate || changed}
        >
          {t('save')}
        </button>
        <button type="button" className="secondary" onClick={close}>
          {t('cancel')}
        </button>
      </div>
    </form>
  );
}
